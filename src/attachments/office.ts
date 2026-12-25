/**
 * The text of Word, Excel, PowerPoint and OpenDocument files, as a model reads it best: headings and lists as Markdown,
 * tables with their rows and columns, what is not text (pictures, charts) named where it stands. No library: these files
 * are a zip of XML.
 */
import { posix } from 'node:path';
import { readEntry, zipEntries, type ZipEntry } from '../util/unzip.js';
import { all, kid, kids, parseXml, scanXml, textOf, type XmlNode } from './xml.js';

/** the most one part of a file may be, unpacked – and all of them together (a zip bomb is small on the disk) */
const MAX_PART = 200 * 1024 * 1024;
const MAX_ALL = 400 * 1024 * 1024;

export interface Extracted {
  text: string;
  /** what it is made of: "12 pages", "3 sheets", "20 slides" */
  size?: string;
  /** pictures in it that are not read */
  pictures?: number;
  /** what the person and the model should know: a part that could not be read */
  notes?: string[];
  /** reading stopped here, the file has more: "row 5120 of sheet Sales", "page 300" */
  until?: string;
}

/** it is said to the person as it is */
export class FileProblem extends Error {}
export const DAMAGED = 'it is damaged or not complete – save it again and attach that one';
export const LOCKED = 'it is protected with a password – save it without one and attach that';

/** the files of the zip an office file is */
export class Parts {
  private used = 0;
  private constructor(private readonly path: string, private readonly entries: Map<string, ZipEntry>) {}

  static async open(path: string): Promise<Parts> {
    let list: ZipEntry[];
    try {
      list = await zipEntries(path);
    } catch {
      throw new FileProblem(DAMAGED);
    }
    return new Parts(path, new Map(list.map((e) => [e.name.replaceAll('\\', '/').replace(/^\/+/, ''), e])));
  }

  has(name: string): boolean { return this.entries.has(name); }
  names(): string[] { return [...this.entries.keys()]; }

  /** a part's text; '' when it is not there */
  async text(name: string): Promise<string> {
    const e = this.entries.get(name);
    if (!e) return '';
    let b: Buffer;
    try {
      b = await readEntry(this.path, e, Math.min(MAX_PART, MAX_ALL - this.used));
    } catch (x) {
      if (x instanceof RangeError || (x as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') throw new FileProblem('what is packed in it is far too large to read');
      throw new FileProblem(DAMAGED);
    }
    this.used += b.length;
    if (b[0] === 0xff && b[1] === 0xfe) return b.toString('utf16le', 2);
    if (b[0] === 0xfe && b[1] === 0xff) return Buffer.from(b.subarray(2)).swap16().toString('utf16le');
    return b.toString('utf8').replace(/^\uFEFF/, '');
  }

  async xml(name: string): Promise<XmlNode | undefined> {
    const t = await this.text(name);
    return t ? broken(() => parseXml(t)) : undefined;
  }

  /** what a part points at (its _rels file), by id: the part in the zip, or the address outside */
  async rels(name: string): Promise<Map<string, { type: string; target: string; outside: boolean }>> {
    const x = await this.xml(posix.join(posix.dirname(name), '_rels', `${posix.basename(name)}.rels`));
    return new Map(kids(kid(x, 'Relationships')).map((r) => {
      const outside = r.a.TargetMode === 'External';
      const t = r.a.Target ?? '';
      return [r.a.Id ?? '', { type: (r.a.Type ?? '').split('/').pop() ?? '', target: outside ? t : t.startsWith('/') ? t.slice(1) : posix.join(posix.dirname(name), t), outside }];
    }));
  }
}

/** what cannot be read as what it should be: the file is damaged */
export const broken = <T>(f: () => T): T => {
  try {
    return f();
  } catch (e) {
    if (e instanceof FileProblem) throw e;
    throw new FileProblem(DAMAGED);
  }
};

/** the id of what an element points at (r:id – some programs call the prefix otherwise) */
const relOf = (n: XmlNode | undefined, name = 'id'): string => n?.a[`r:${name}`] ?? Object.entries(n?.a ?? {}).find(([k]) => k.endsWith(`:${name}`))?.[1] ?? '';
export const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;
/** a cell's text on one line of a table */
export const cell = (s: string): string => s.trim().replace(/\s*[\r\n]\s*/g, ' / ').replaceAll('|', '\\|');
const row = (cells: string[]): string => `| ${cells.map(cell).join(' | ')} |`;
export const table = (rows: string[][]): string => {
  const wide = Math.max(0, ...rows.map((r) => r.length));
  if (!wide) return '';
  const full = rows.map((r) => row([...r, ...Array<string>(wide - r.length).fill('')]));
  return [full[0], `|${' --- |'.repeat(wide)}`, ...full.slice(1)].join('\n');
};
export const joined = (blocks: string[]): string => blocks.map((b) => b.replace(/[ \t]+$/gm, '')).filter((b) => b.trim()).join('\n\n').replace(/\n{3,}/g, '\n\n');

/** a list's or a heading's number as it is written: 2, 02, b, B, ii, II */
export function numberAs(n: number, format: string): string {
  if (/roman|^i$/i.test(format) && n > 0 && n < 4000) {
    let left = n;
    const r = ([[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']] as const).map(([v, t]) => { const k = Math.floor(left / v); left -= k * v; return t.repeat(k); }).join('');
    return /upper|I/.test(format) ? r.toUpperCase() : r;
  }
  // (after z come aa, bb, cc – Word counts so up to 780)
  if (/letter|^a$/i.test(format) && n > 0 && n <= 780) { const l = String.fromCharCode(97 + ((n - 1) % 26)).repeat(Math.floor((n - 1) / 26) + 1); return /upper|A/.test(format) ? l.toUpperCase() : l; }
  return format === 'decimalZero' ? String(n).padStart(2, '0') : String(n);
}

/** the letters of the font Symbol: Greek ones, and the signs of a formula ('\0': one that is not known) */
const inSymbol = Object.fromEntries([
  [0x20, ' !∀#∃%&∋()*+,-./0123456789:;<=>?≅ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ[∴]⊥_\0αβχδεφγηιϕκλμνοπθρστυϖωξψζ{|}∼'],
  [0xa1, 'ϒ′≤⁄∞ƒ♣♦♥♠↔←↑→↓°±″≥×∝∂•÷≠≡≈…'],
  [0xc0, 'ℵℑℜ℘⊗⊕∅∩∪⊃⊇⊄⊂⊆∈∉∠∇®©™∏√⋅¬∧∨⇔⇐⇑⇒⇓◊〈®©™Σ'],
  [0xf1, '〉∫'],
].flatMap(([from, l]) => [...(l as string)].map((c, i) => [(from as number) + i, c]).filter(([, c]) => c !== '\0'))) as Record<number, string>;

/** signs written with a letter of a sign font: an arrow Word made of "-->", the boxes of a form */
const SIGNS: Record<string, Record<number, string>> = {
  wingdings: { 0x4a: '☺', 0x4c: '☹', 0x6c: '●', 0x6e: '■', 0x6f: '☐', 0x71: '☐', 0x72: '☐', 0x9f: '•', 0xa7: '▪', 0xa8: '☐', 0xd8: '➢', 0xdf: '←', 0xe0: '→', 0xe1: '↑', 0xe2: '↓', 0xe7: '←', 0xe8: '→', 0xef: '⇐', 0xf0: '⇒', 0xf3: '⇔', 0xfb: '✗', 0xfc: '✓', 0xfd: '☒', 0xfe: '☑' },
  'wingdings 2': { 0x4f: '✗', 0x50: '✓', 0x51: '☒', 0x52: '☑', 0x53: '☒', 0x54: '☒', 0xa3: '☐' },
  symbol: inSymbol,
};
export const sign = (font: string, code: number): string => {
  const own = SIGNS[font.trim().toLowerCase()];
  const low = code >= 0xf000 && code <= 0xf0ff ? code - 0xf000 : code;
  // (a bullet that was pasted from a PDF into a text: the letter came along, its font did not)
  if (code === 0xf0b7 && !own && !/webdings|wingdings/i.test(font)) return '•';
  return own?.[low] ?? (code >= 0xe000 && code <= 0xf8ff || own || /webdings|wingdings/i.test(font) || !(code > 31) ? '[sign]' : String.fromCodePoint(code));
};

/** the words of a SmartArt drawing: they are in a part of their own */
const diagramText = (data: XmlNode | undefined): string => all(data, 'pt').map((x) => kids(kid(x, 't'), 'p').map((l) => all(l, 't').map(textOf).join('')).join(' ').trim()).filter(Boolean).map((t) => `- ${t.replace(/\s*\n\s*/g, ' ')}`).join('\n');

/** more than one letter needs brackets: 10^6, x^(n+1) */
const group = (t: string): string => (/^(?:[\p{L}\p{N}]|\d+)$/u.test(t.trim()) ? t.trim() : `(${t.trim()})`);

// ---------- Word ----------

export async function docxText(p: Parts): Promise<Extracted> {
  const main = [...(await p.rels('')).values()].find((r) => r.type === 'officeDocument')?.target ?? 'word/document.xml';
  const doc = await p.xml(main);
  const body = kid(kids(doc)[0], 'body');
  if (!body) throw new FileProblem('it has no Word text in it – is it really a Word document?');
  const rels = await p.rels(main);
  const part = (type: string): string | undefined => [...rels.values()].find((r) => r.type === type)?.target;
  const read = async (type: string): Promise<XmlNode | undefined> => { const t = part(type); return t ? p.xml(t) : undefined; };
  const [styles, numbering, footnotes, endnotes, comments] = await Promise.all([read('styles'), read('numbering'), read('footnotes'), read('endnotes'), read('comments')]);

  // a heading is known by its style's name or outline level: the style's id is translated ("Balk1" in a Turkish Word)
  const level = new Map<string, number>();
  const based = new Map<string, string>();
  for (const s of kids(kids(styles)[0], 'style')) {
    const id = s.a.styleId ?? '';
    const name = kid(s, 'name')?.a.val ?? '';
    const h = /^heading (\d)$/i.exec(name)?.[1];
    const outline = kid(s, 'pPr', 'outlineLvl')?.a.val;
    if (h) level.set(id, Number(h));
    else if (/^title$/i.test(name)) level.set(id, 1);
    else if (outline !== undefined && Number(outline) < 9) level.set(id, Number(outline) + 1);
    const b = kid(s, 'basedOn')?.a.val;
    if (b) based.set(id, b);
  }
  const levelOf = (id: string | undefined): number | undefined => {
    for (let i = 0; id && i < 10; i++, id = based.get(id)) if (level.has(id)) return level.get(id);
    return undefined;
  };
  // lists: bullets or numbers, by the list and its level. Lists of one kind (abstractNum) go on counting where the one
  // before stopped, unless it says with what it begins
  const kinds = kids(kids(numbering)[0], 'abstractNum');
  const kindOf = new Map(kinds.map((x) => {
    const link = kid(x, 'numStyleLink')?.a.val;
    return [x.a.abstractNumId, (link && kinds.find((k) => kid(k, 'styleLink')?.a.val === link)) || x];
  }));
  const lists = new Map(kids(kids(numbering)[0], 'num').map((x) => [x.a.numId, { kind: kindOf.get(kid(x, 'abstractNumId')?.a.val ?? ''), own: kids(x, 'lvlOverride'), begun: new Set<number>() }]));
  const styleNums = new Map(kids(kids(styles)[0], 'style').map((s) => [s.a.styleId ?? '', kid(s, 'pPr', 'numPr')]));
  const counts = new Map<XmlNode, Array<number | undefined>>();
  /** the number or bullet before a paragraph, and how far in it stands */
  const listMark = (num: XmlNode | undefined, style: string | undefined): { text: string; bullet: boolean; level: number } | undefined => {
    // what the paragraph does not say its style does, or the one that is based on
    let id = kid(num, 'numId')?.a.val;
    let at = kid(num, 'ilvl')?.a.val;
    for (let i = 0, st = style; st && i < 10 && !(id && at); i++, st = based.get(st)) {
      const own = styleNums.get(st);
      const its = kid(own, 'numId')?.a.val;
      if (!id && its) at ??= kid(own, 'ilvl')?.a.val ?? kids(lists.get(its)?.kind, 'lvl').find((l) => kid(l, 'pStyle')?.a.val === st)?.a.ilvl;
      id ??= its;
    }
    const list = id && id !== '0' ? lists.get(id) : undefined;
    if (!id || id === '0') return undefined;
    const level = Number(at ?? 0);
    const defOf = (l: number): XmlNode | undefined => kid(list?.own.find((o) => o.a.ilvl === String(l)), 'lvl') ?? kids(list?.kind, 'lvl').find((x) => x.a.ilvl === String(l));
    const format = (l: number): string => kid(defOf(l), 'numFmt')?.a.val ?? 'decimal';
    const def = defOf(level);
    if (!list?.kind || !def) return { text: '-', bullet: true, level };
    const startOf = (l: number): number => Number(kid(list.own.find((o) => o.a.ilvl === String(l)), 'startOverride')?.a.val ?? kid(defOf(l), 'start')?.a.val ?? 1);
    const c = counts.get(list.kind) ?? [];
    counts.set(list.kind, c);
    const anew = !list.begun.has(level) && list.own.some((o) => o.a.ilvl === String(level) && kid(o, 'startOverride'));
    list.begun.add(level);
    // (a level begins again after each one over it – or only after those the list says, or never: 0)
    for (let l = level + 1; l < c.length; l++) if (level < Number(kid(defOf(l), 'lvlRestart')?.a.val ?? 9)) c[l] = undefined;
    for (let l = 0; l < level; l++) c[l] ??= startOf(l);
    const was = c[level];
    c[level] = was === undefined || anew ? startOf(level) : was + 1;
    if (format(level) === 'bullet' || format(level) === 'none') return { text: '-', bullet: true, level };
    const legal = !!kid(def, 'isLgl');
    const text = (kid(def, 'lvlText')?.a.val ?? `%${level + 1}.`).replace(/%(\d)/g, (_all, n: string) => numberAs(c[Number(n) - 1] ?? 1, legal ? 'decimal' : format(Number(n) - 1))).trim();
    return text ? { text, bullet: false, level } : undefined;
  };

  const diagrams = new Map<string, string>();
  for (const [id, r] of rels) if (r.type === 'diagramData') diagrams.set(id, diagramText(await p.xml(r.target)));

  let pictures = 0;
  const seenNotes: Array<{ mark: string; text: string }> = [];
  const noteText = (tree: XmlNode | undefined, kind: string, id: string | undefined): string => blocks(kids(kids(tree)[0], kind).find((n) => n.a.id === id)).join(' ').trim();

  /** the text of a paragraph's runs */
  const inline = (n: XmlNode): string => {
    let out = '';
    for (const x of n.c) {
      if (typeof x === 'string') continue;
      switch (x.n) {
        // deleted or moved away with "track changes": not in the text any more
        case 'del': case 'moveFrom': case 'delText': case 'instrText': case 'pPr': case 'rPr': case 'Fallback': break;
        case 't': out += textOf(x); break;
        case 'tab': case 'ptab': out += '\t'; break;
        case 'br': case 'cr': out += '\n'; break;
        case 'noBreakHyphen': out += '-'; break;
        case 'sym': out += sign(x.a.font ?? '', parseInt(x.a.char ?? '', 16) || 0); break;
        // a box to tick, of a form
        case 'fldChar': { const box = kid(x, 'ffData', 'checkBox'); const on = kid(box, 'checked') ?? kid(box, 'default'); if (box) out += on && !/^(0|false|off)$/.test(on.a.val ?? '') ? '☒' : '☐'; break; }
        // raised or lowered: 10⁶ is not 106
        case 'r': {
          const t = inline(x);
          const at = kid(x, 'rPr', 'vertAlign')?.a.val;
          out += /^[\p{L}\p{N}+\-–]/u.test(t) && out.trim() ? (at === 'superscript' ? `^${t}` : at === 'subscript' ? `_${t}` : t) : t;
          break;
        }
        // equations
        case 'f': out += kid(x, 'num') ? `${group(inline(kid(x, 'num')!))}/${group(kid(x, 'den') ? inline(kid(x, 'den')!) : '')}` : inline(x); break;
        case 'sSup': case 'sSub': case 'sSubSup': {
          const of = (name: string): string => (kid(x, name) ? inline(kid(x, name)!) : '');
          out += `${of('e')}${kid(x, 'sub') ? `_${group(of('sub'))}` : ''}${kid(x, 'sup') ? `^${group(of('sup'))}` : ''}`;
          break;
        }
        case 'rad': { const deg = kid(x, 'deg') ? inline(kid(x, 'deg')!).trim() : ''; out += `${deg ? `[${deg}]` : ''}√${group(kid(x, 'e') ? inline(kid(x, 'e')!) : '')}`; break; }
        case 'nary': {
          const of = (name: string): string => (kid(x, name) ? inline(kid(x, name)!).trim() : '');
          out += `${kid(x, 'naryPr', 'chr')?.a.val ?? '∫'}${of('sub') ? `_${group(of('sub'))}` : ''}${of('sup') ? `^${group(of('sup'))}` : ''} ${of('e')}`;
          break;
        }
        case 'd': { const own = kid(x, 'dPr'); out += kid(x, 'e') ? `${kid(own, 'begChr')?.a.val ?? '('}${kids(x, 'e').map(inline).join(kid(own, 'sepChr')?.a.val ?? '|')}${kid(own, 'endChr')?.a.val ?? ')'}` : inline(x); break; }
        case 'hyperlink': {
          const to = rels.get(relOf(x));
          const t = inline(x);
          out += to?.outside && to.target && !t.includes(to.target) ? `${t} (${to.target})` : t;
          break;
        }
        case 'footnoteReference': case 'endnoteReference': {
          const foot = x.n === 'footnoteReference';
          const text = noteText(foot ? footnotes : endnotes, foot ? 'footnote' : 'endnote', x.a.id);
          if (text) { seenNotes.push({ mark: `[^${seenNotes.length + 1}]`, text }); out += seenNotes.at(-1)!.mark; }
          break;
        }
        case 'commentReference': {
          const c = kids(kids(comments)[0], 'comment').find((k) => k.a.id === x.a.id);
          const text = blocks(c).join(' ').trim();
          if (text) out += ` [comment${c?.a.author ? ` by ${c.a.author}` : ''}: ${text}]`;
          break;
        }
        case 'drawing': case 'pict': case 'object': {
          const said = all(x, 'txbxContent').filter((b) => !within(x, 'Fallback', b)).flatMap((b) => blocks(b)).join('\n');
          if (all(x, 'blip').length || all(x, 'imagedata').length) {
            pictures++;
            const alt = all(x, 'docPr').map((d) => d.a.descr).find(Boolean) ?? '';
            out += `[picture${alt ? `: ${alt.replace(/\s+/g, ' ').slice(0, 200)}` : ''}]`;
          } else if (all(x, 'chart').length) out += '[chart]';
          else if (all(x, 'relIds').length) out += `\n[diagram]\n${diagrams.get(relOf(all(x, 'relIds')[0], 'dm')) ?? ''}\n`;
          // (its words are not the ones beside it)
          if (said) out += `\n${said}\n`;
          break;
        }
        default: out += inline(x);
      }
    }
    return out;
  };

  /** the paragraphs and tables in a part of the document */
  const blocks = (n: XmlNode | undefined, inCell = false): string[] => {
    const out: string[] = [];
    let listed = false;
    for (const x of n?.c ?? []) {
      if (typeof x === 'string') continue;
      if (x.n === 'p') {
        const pr = kid(x, 'pPr');
        const style = kid(pr, 'pStyle')?.a.val;
        const outline = kid(pr, 'outlineLvl')?.a.val;
        const h = outline !== undefined && Number(outline) < 9 ? Number(outline) + 1 : levelOf(style);
        const t = inline(x);
        const no = listMark(kid(pr, 'numPr'), style);
        const mark = no && `${'  '.repeat(no.level + (deeper.get(style ?? '') ?? 0))}${no.text} `;
        if (!t.trim()) continue;
        if (h) { out.push(`${'#'.repeat(Math.min(6, h))} ${no && !no.bullet ? `${no.text} ` : ''}${t.trim().replace(/\s*\n\s*/g, ' ')}`); listed = false; continue; }
        if (mark) {
          const line = mark + t.trim().replace(/\n/g, `\n${' '.repeat(mark.length)}`);
          if (listed) out[out.length - 1] += `\n${line}`;
          else out.push(line);
          listed = true;
          continue;
        }
        out.push(t.replace(/^\n+|\n+$/g, ''));
        listed = false;
      } else if (x.n === 'tbl') {
        listed = false;
        const rows = rowsOf(x).map((r) => cellsOf(r).flatMap((c) => {
          // merged with the one above: said there
          const span = Number(kid(c, 'tcPr', 'gridSpan')?.a.val ?? 1);
          const below = kid(c, 'tcPr', 'vMerge');
          return [below && below.a.val !== 'restart' ? '' : blocks(c, true).join('\n'), ...Array<string>(Math.max(0, Math.min(60, span) - 1)).fill('')];
        }));
        // (a table in a cell of another one: its rows on lines, Markdown has no such thing)
        out.push(inCell ? rows.map((r) => r.join(', ')).join('\n') : table(rows));
      } else if (x.n !== 'del' && x.n !== 'moveFrom' && x.n !== 'Fallback' && x.n !== 'sectPr' && x.n !== 'pPr') {
        // a content control, a change that was accepted, a choice between two forms of the same
        out.push(...blocks(x, inCell));
      }
    }
    return out;
  };
  // ("List Bullet 2": a list of its own one step in, not the second level of the first one)
  const deeper = new Map(kids(kids(styles)[0], 'style').map((s) => [s.a.styleId ?? '', Number(/^list (?:bullet|number|continue) (\d)$/i.exec(kid(s, 'name')?.a.val ?? '')?.[1] ?? 1) - 1]));

  const main_ = blocks(body);
  const out: string[] = [];
  const edges: string[] = [];
  for (const r of rels.values()) {
    if (r.type !== 'header' && r.type !== 'footer') continue;
    const t = blocks(kids(await p.xml(r.target))[0]).join(' / ').replace(/\s*\n\s*/g, ' / ').trim();
    if (/\p{L}/u.test(t) && !edges.some((e) => e.endsWith(`: ${t}`))) edges.push(`${r.type === 'header' ? 'Page header' : 'Page footer'}: ${t}`);
  }
  if (edges.length) out.push(edges.join('\n'));
  out.push(...main_);
  if (seenNotes.length) out.push(seenNotes.map((n) => `${n.mark}: ${n.text}`).join('\n'));
  return { text: joined(out), ...(pictures ? { pictures } : {}) };
}

/** rows and cells, also the ones in content controls */
const rowsOf = (t: XmlNode): XmlNode[] => kids(t).flatMap((x) => (x.n === 'tr' ? [x] : x.n === 'sdt' || x.n === 'sdtContent' || x.n === 'ins' ? rowsOf(x) : []));
const cellsOf = (r: XmlNode): XmlNode[] => kids(r).flatMap((x) => (x.n === 'tc' ? [x] : x.n === 'sdt' || x.n === 'sdtContent' ? cellsOf(x) : []));
/** is `x` inside an element called `name` below `root`? */
const within = (root: XmlNode, name: string, x: XmlNode): boolean => all(root, name).some((f) => all(f, x.n).includes(x));

// ---------- Excel ----------

export const colName = (i: number): string => {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};
const colIndex = (ref: string): number => {
  let n = 0;
  for (const c of ref) {
    const k = c.charCodeAt(0) - 64;
    if (k < 1 || k > 26) break;
    n = n * 26 + k;
  }
  return n - 1;
};

/** how a cell's number is shown: a date, a time, a percentage, an amount of money; 'either' is a date in one country's Excel and a time in another's */
export type Shown = 'date' | 'time' | 'datetime' | 'span' | 'percent' | 'either' | { money: string } | undefined;
export const BUILT_IN: Record<number, Shown> = {
  9: 'percent', 10: 'percent', 14: 'date', 15: 'date', 16: 'date', 17: 'date', 18: 'time', 19: 'time', 20: 'time', 21: 'time', 22: 'datetime', 45: 'time', 46: 'span', 47: 'time',
  // (what the Japanese, Chinese and Korean ones have besides: the file does not say what they are)
  ...Object.fromEntries([27, 28, 29, 30, 31, 36, 50, 51, 54, 57, 58].map((n) => [n, 'date' as const])), 32: 'time', 33: 'time',
  ...Object.fromEntries([34, 35, 52, 53, 55, 56].map((n) => [n, 'either' as const])),
};
export function shownAs(code: string): Shown {
  // the part for positive numbers, without its texts, colours and conditions
  // (_€: a gap as wide as the sign; [$-41F]: only a language)
  const c = code.replace(/_./g, '').replace(/\*./g, '').replace(/\[\$-[^\]]*\]/g, '');
  const money = /\[\$([^\]-]+)(?:-[^\]]*)?\]/.exec(c)?.[1] ?? /[₺€$£¥]/.exec(c)?.[0] ?? /"\s*(TL|TRY|USD|EUR|GBP)\s*"/i.exec(c)?.[1];
  const f = code.split(';')[0].replace(/"[^"]*"/g, '').replace(/\\./g, '').replace(/_./g, '').replace(/\*./g, '');
  if (/\[(h+|m+|s+)\]/i.test(f)) return 'span';
  const g = f.replace(/\[[^\]]*\]/g, '');
  if (g.includes('%')) return 'percent';
  if (/general/i.test(g)) return money ? { money } : undefined;
  const time = /[hs]/i.test(g);
  const date = /[yd]/i.test(g) || (/m/i.test(g) && !time);
  if (date || time) return date && time ? 'datetime' : date ? 'date' : 'time';
  return money ? { money: money.trim() } : undefined;
}

/** a letter Excel writes as its code: _x000D_ */
const decoded = (t: string): string => (t.includes('_x') ? t.replace(/_x([0-9a-f]{4})_/gi, (_all, h: string) => String.fromCharCode(parseInt(h, 16))) : t);

const DAY = 86_400_000;
const two = (n: number): string => String(n).padStart(2, '0');
const tidy = (n: number): string => String(Number(n.toPrecision(15)));
/** a cell's number as text; dates as 2026-12-25 whatever the cell's own format is */
export function showNumber(raw: string, how: Shown, from1904 = false): string {
  const v = Number(raw);
  const as = how === 'either' ? (v < 1 ? 'time' : 'date') : how;
  if (!as || raw.trim() === '' || !Number.isFinite(v)) return Number.isFinite(v) && raw.trim() ? tidy(v) : raw;
  if (as === 'percent') return `${tidy(v * 100)}%`;
  if (typeof as === 'object') return `${tidy(v)} ${as.money}`;
  const clock = (days: number): string => {
    const s = Math.round((days - Math.floor(days)) * 86_400);
    return `${two(Math.floor(s / 3600) % 24)}:${two(Math.floor(s / 60) % 60)}${s % 60 ? `:${two(s % 60)}` : ''}`;
  };
  if (as === 'span') { const s = Math.round(v * 86_400); return `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`; }
  if (as === 'time') return clock(v);
  if (v < 0 || v > 2_958_466) return tidy(v);
  // day 60 of Excel's calendar is 29 February 1900, which never was
  const epoch = from1904 ? Date.UTC(1904, 0, 1) : v < 60 ? Date.UTC(1899, 11, 31) : Date.UTC(1899, 11, 30);
  const d = new Date(Math.round((epoch + v * DAY) / 1000) * 1000);
  const day = d.toISOString().slice(0, 10);
  const t = clock(v);
  return as === 'datetime' || (as === 'date' && v % 1 > 1e-6) ? `${day} ${t}` : day;
}

/** a formula that belongs to all of its cells together, in the way Excel shows it */
export const arrayText = (ref: string, over: string, formula: string): string => (over ? `${over}: {=${formula}} (one array formula for all of them)` : `${ref}: {=${formula}}`);
/** what stands in the cells of a data table, in the way Excel shows it: the cells that take the values of its first row and of its first column */
export const tableText = (both: boolean, alongRow: boolean, first: string, second: string): string => `TABLE(${both ? `${first},${second}` : alongRow ? `${first},` : `,${first}`})`;
/** one row of a sheet, with its number */
export const rowLine = (no: number, cells: string[]): string => `| ${no} | ${Array.from(cells, (c) => cell(c ?? '')).join(' | ')} |`;
/** a sheet: its rows under the names of the columns, and what stands beside them */
export function sheetText(title: string, s: { lines: string[]; width: number; formulas: string[]; moreFormulas: number; unread?: number; merged: string[]; more: string[] }): string {
  const beside = [
    ...(s.formulas.length ? [`Formulas: ${s.formulas.join('; ')}${s.moreFormulas ? ` and ${s.moreFormulas} more` : ''}`] : []),
    ...(s.unread ? [`(${plural(s.unread, 'formula')} could not be read; what ${s.unread === 1 ? 'it comes' : 'they come'} to is in the table)`] : []),
    ...(s.merged.length ? [`Merged cells: ${s.merged.slice(0, 100).join(', ')}${s.merged.length > 100 ? ` and ${s.merged.length - 100} more` : ''}`] : []),
    ...s.more,
  ];
  const head = s.width ? `| row | ${Array.from({ length: s.width }, (_, i) => colName(i)).join(' | ')} |\n|${' --- |'.repeat(s.width + 1)}\n` : '';
  return `${title}\n\n${s.lines.length ? head + s.lines.join('\n') : '(empty)'}${beside.length ? `\n\n${beside.join('\n')}` : ''}`;
}

export async function xlsxText(p: Parts, max: number): Promise<Extracted> {
  const main = [...(await p.rels('')).values()].find((r) => r.type === 'officeDocument')?.target ?? 'xl/workbook.xml';
  const wb = kids(await p.xml(main))[0];
  const sheets = kids(kid(wb, 'sheets'), 'sheet');
  if (!sheets.length) throw new FileProblem('it has no sheets in it – is it really an Excel file?');
  const from1904 = ['1', 'true'].includes(kid(wb, 'workbookPr')?.a.date1904 ?? '');
  const rels = await p.rels(main);
  const part = (type: string): string | undefined => [...rels.values()].find((r) => r.type === type)?.target;

  const strings: string[] = [];
  const shared = part('sharedStrings');
  if (shared) {
    let cur = '';
    let inT = false;
    const x = await p.text(shared);
    broken(() => scanXml(x, {
      // (rPh: how a Japanese text is read aloud)
      open: (n) => { if (n === 'rPh') return false; if (n === 'si') cur = ''; if (n === 't') inT = true; },
      close: (n) => { if (n === 't') inT = false; if (n === 'si') strings.push(decoded(cur)); },
      text: (t) => { if (inT) cur += t; },
    }));
  }
  const st = part('styles');
  const styles = kids(st ? await p.xml(st) : undefined)[0];
  const codes = new Map(kids(kid(styles, 'numFmts'), 'numFmt').map((f) => [Number(f.a.numFmtId), f.a.formatCode ?? '']));
  const people = new Map<string, string>();
  for (const r of rels.values()) if (r.type === 'person') for (const x of all(await p.xml(r.target), 'person')) people.set(x.a.id ?? '', x.a.displayName ?? '');
  const formats = kids(kid(styles, 'cellXfs'), 'xf').map((x) => { const id = Number(x.a.numFmtId ?? 0); return codes.has(id) ? shownAs(codes.get(id)!) : BUILT_IN[id]; });

  const out: string[] = [];
  let pictures = 0;
  let left = max;
  let until = '';
  for (const s of sheets) {
    const r = rels.get(relOf(s));
    const title = `## Sheet: ${s.a.name ?? ''}${s.a.state && s.a.state !== 'visible' ? ' (hidden)' : ''}`;
    if (!r || r.type !== 'worksheet') { out.push(`${title}\n\n(${r?.type === 'chartsheet' ? 'a chart' : 'not a table'})`); continue; }
    const own = await p.rels(r.target);
    const xml = await p.text(r.target);
    const lines: string[] = [];
    const formulas: string[] = [];
    const merged: string[] = [];
    let width = 0;
    let rowNo = 0;
    let cells: string[] = [];
    let ref = '';
    let type = '';
    let style = 0;
    let at = -1;
    let value = '';
    let formula = '';
    let into: 'v' | 'f' | 't' | undefined;
    // one formula filled over many cells is written once, in the first: the others only name it
    let over = '';
    /** one formula for all of its cells together, typed as {=…}: nothing in it moves along */
    let array = false;
    let same: string | undefined;
    const filled = new Map<string, string>();
    let moreFormulas = 0;
    broken(() => scanXml(xml, {
      open: (n, attrs) => {
        if (n === 'row') { const a = attrs(); rowNo = Number(a.r) || rowNo + 1; cells = []; at = -1; }
        else if (n === 'c') { const a = attrs(); ref = a.r ?? ''; type = a.t ?? 'n'; style = Number(a.s ?? 0); at = ref ? colIndex(ref) : at + 1; value = ''; formula = ''; over = ''; array = false; same = undefined; }
        else if (n === 'f') { const a = attrs(); into = n; if (a.t === 'shared') same = a.si ?? ''; array = a.t === 'array' || a.t === 'dataTable'; if (a.t && a.ref && a.ref !== ref) over = a.ref; if (a.t === 'dataTable') formula = tableText(a.dt2D === '1' || a.dt2D === 'true', a.dtr === '1' || a.dtr === 'true', a.r1 ?? '', a.r2 ?? ''); }
        else if (n === 'v' || n === 't') into = n;
        else if (n === 'mergeCell') merged.push(attrs().ref ?? '');
        else if (n === 'rPh') return false;
      },
      text: (t) => { if (into === 'f') formula += t; else if (into) value += t; },
      close: (n) => {
        if (n === 'v' || n === 'f' || n === 't') into = undefined;
        else if (n === 'c') {
          let v = value;
          if (type === 's') v = strings[Number(value)] ?? '';
          else if (type === 'b') v = value === '1' ? 'TRUE' : value === '0' ? 'FALSE' : value;
          else if (type === 'n') v = showNumber(value, formats[style], from1904);
          else if (type === 'str' || type === 'inlineStr') v = decoded(value);
          else if (type === 'd') v = value.replace(/T00:00:00(\.0+)?Z?$/, '').replace('T', ' ');
          if (formula) {
            if (same !== undefined) filled.set(same, `${formula} (as in ${ref})`);
            // a file made by a program has formulas without what they come to (one that comes to an empty text is empty)
            if (!v && type !== 'str') v = `=${formula}`;
            if (!v.startsWith('=') || over || array) {
              if (formulas.length < 200) formulas.push(array ? arrayText(ref, over, formula) : over ? `${over}: =${formula} (written for ${ref}, filled over all of them)` : `${ref}: =${formula}`);
              else moreFormulas++;
            }
          } else if (same !== undefined && !v && type !== 'str' && filled.has(same)) v = `=${filled.get(same)}`;
          if (v && at >= 0 && at < 16_384) { cells[at] = v; width = Math.max(width, at + 1); }
        } else if (n === 'row' && cells.length) {
          const line = rowLine(rowNo, cells);
          if (left < line.length) { until ||= `row ${rowNo} of sheet ${s.a.name ?? ''}`; return false; }
          left -= line.length + 1;
          lines.push(line);
        }
        return undefined;
      },
    }));
    const more: string[] = [];
    // today's comments, with their answers; beside each one stands a copy for older versions, with a notice in it
    const threads = new Set<string>();
    for (const rel of own.values()) {
      if (rel.type !== 'threadedComment') continue;
      for (const c of all(await p.xml(rel.target), 'threadedComment')) {
        const who = people.get(c.a.personId ?? '');
        threads.add(c.a.ref ?? '');
        more.push(`${c.a.parentId ? 'Answer' : 'Comment'} on ${c.a.ref}${who ? ` by ${who}` : ''}: ${textOf(kid(c, 'text')).replace(/\s+/g, ' ').trim()}`);
      }
    }
    for (const rel of own.values()) {
      if (rel.type === 'comments') {
        const x = kids(await p.xml(rel.target))[0];
        const who = kids(kid(x, 'authors'), 'author').map(textOf);
        for (const c of kids(kid(x, 'commentList'), 'comment')) {
          const by = who[Number(c.a.authorId)] ?? '';
          const copy = by.startsWith('tc=');
          if (copy && threads.has(c.a.ref ?? '')) continue;
          const t = decoded(all(c, 't').map(textOf).join('')).replace(/\s+/g, ' ').trim();
          more.push(`Comment on ${c.a.ref}${by && !copy ? ` by ${by}` : ''}: ${copy ? t.replace(/^\[[^\]]*\].*?https?:\S+\s+\S+:\s*/, '') : t}`);
        }
      }
      if (rel.type === 'drawing') {
        const drawing = await p.xml(rel.target);
        const its = await p.rels(rel.target);
        pictures += all(drawing, 'pic').length;
        for (const b of all(drawing, 'txBody')) {
          const t = kids(b, 'p').map((l) => all(l, 't').map(textOf).join('')).join(' / ').replace(/\s+/g, ' ').replace(/^[ /]+|[ /]+$/g, '');
          if (t) more.push(`Text box: ${t}`);
        }
        const charts = all(drawing, 'graphicFrame').filter((g) => all(g, 'chart').length).length;
        if (charts) more.push(charts === 1 ? '[chart]' : `[${charts} charts]`);
        for (const d of all(drawing, 'relIds')) more.push(`[diagram]\n${diagramText(await p.xml(its.get(relOf(d, 'dm'))?.target ?? ''))}`);
      }
    }
    out.push(sheetText(title, { lines, width, formulas, moreFormulas, merged, more }));
    if (until) break;
  }
  return { text: joined(out), size: plural(sheets.length, 'sheet'), ...(pictures ? { pictures } : {}), ...(until ? { until } : {}) };
}

// ---------- PowerPoint ----------

export async function pptxText(p: Parts): Promise<Extracted> {
  const main = [...(await p.rels('')).values()].find((r) => r.type === 'officeDocument')?.target ?? 'ppt/presentation.xml';
  const pres = kids(await p.xml(main))[0];
  const rels = await p.rels(main);
  const order = kids(kid(pres, 'sldIdLst'), 'sldId').map((s) => rels.get(relOf(s))?.target).filter((x): x is string => !!x);
  if (!pres || pres.n !== 'presentation') throw new FileProblem('it has no slides in it – is it really a PowerPoint file?');
  let pictures = 0;
  const people = new Map<string, string>();
  for (const r of rels.values()) if (r.type === 'commentAuthors' || r.type === 'authors') for (const x of [...all(await p.xml(r.target), 'cmAuthor'), ...all(await p.xml(r.target), 'author')]) people.set(x.a.id ?? '', x.a.name ?? '');
  const paragraphs = (body: XmlNode | undefined): string => kids(body, 'p').map((x) => {
    const t = kids(x).map((r) => (r.n === 'r' || r.n === 'fld' ? textOf(kid(r, 't')) : r.n === 'br' ? '\n' : r.n === 'm' || r.n === 'AlternateContent' ? all(r, 't').map(textOf).join('') : '')).join('');
    const lvl = Number(kid(x, 'pPr')?.a.lvl ?? 0);
    return t.trim() ? `${'  '.repeat(lvl)}${t.trim()}` : '';
  }).filter(Boolean).join('\n');
  const out: string[] = [];
  for (const [i, name] of order.entries()) {
    const slide = kids(await p.xml(name))[0];
    const own = await p.rels(name);
    let title = '';
    const body: string[] = [];
    const shapes = async (tree: XmlNode | undefined): Promise<void> => {
      for (const s of kids(tree)) {
        if (s.n === 'sp') {
          const ph = kid(s, 'nvSpPr', 'nvPr', 'ph')?.a.type;
          const t = paragraphs(kid(s, 'txBody'));
          if (/title/i.test(ph ?? '') && !title) title = t.replace(/\s*\n\s*/g, ' ');
          else if (t && ph !== 'sldNum' && ph !== 'dt' && ph !== 'ftr') body.push(t);
        } else if (s.n === 'pic') {
          pictures++;
          const alt = kid(s, 'nvPicPr', 'cNvPr')?.a.descr;
          body.push(`[picture${alt ? `: ${alt.replace(/\s+/g, ' ').slice(0, 200)}` : ''}]`);
        } else if (s.n === 'graphicFrame') {
          const t = all(s, 'tbl')[0];
          if (t) body.push(table(kids(t, 'tr').map((r) => kids(r, 'tc').map((c) => paragraphs(kid(c, 'txBody'))))));
          else if (all(s, 'chart').length) body.push('[chart]');
          else {
            // a SmartArt drawing: its words are in a part of their own
            const id = relOf(all(s, 'relIds')[0], 'dm');
            const said = id ? diagramText(await p.xml(own.get(id)?.target ?? '')) : '';
            if (said) body.push(said);
          }
        } else if (s.n === 'grpSp') await shapes(s);
        else if (s.n === 'AlternateContent') await shapes(kid(s, 'Choice'));
      }
    };
    await shapes(kid(slide, 'cSld', 'spTree'));
    const notes = [...own.values()].find((r) => r.type === 'notesSlide')?.target;
    const said = notes ? kids(kid(kids(await p.xml(notes))[0], 'cSld', 'spTree'), 'sp').filter((s) => kid(s, 'nvSpPr', 'nvPr', 'ph')?.a.type === 'body').map((s) => paragraphs(kid(s, 'txBody'))).join('\n').trim() : '';
    if (said) body.push(`Speaker notes: ${said}`);
    for (const r of own.values()) {
      if (r.type !== 'comments') continue;
      const by = (x: XmlNode): string => (people.get(x.a.authorId ?? '') ? ` by ${people.get(x.a.authorId ?? '')}` : '');
      const words = (x: XmlNode): string => (textOf(kid(x, 'text')) || paragraphs(kid(x, 'txBody'))).replace(/\s+/g, ' ').trim();
      for (const c of all(await p.xml(r.target), 'cm')) body.push([`[comment${by(c)}: ${words(c)}]`, ...all(c, 'reply').map((x) => `[answer${by(x)}: ${words(x)}]`)].join('\n'));
    }
    out.push(`## Slide ${i + 1}${title ? `: ${title}` : ''}${slide?.a.show === '0' ? ' (hidden)' : ''}`, ...body);
  }
  return { text: joined(out), size: plural(order.length, 'slide'), ...(pictures ? { pictures } : {}) };
}

// ---------- OpenDocument (LibreOffice) ----------

export async function odfText(p: Parts, max: number): Promise<Extracted> {
  const content = kids(await p.xml('content.xml'))[0];
  const body = kids(kid(content, 'body'))[0];
  if (!body) throw new FileProblem('it has no text in it – is it really an OpenDocument file?');
  let pictures = 0;
  const notes: string[] = [];
  const own = kid(content, 'automatic-styles');
  const common = body.n === 'text' ? kids(await p.xml('styles.xml'))[0] : undefined;
  // which levels of a list are numbered; which paragraphs are the title (a style of the document's own is based on it)
  const listStyles = new Map([...all(common, 'list-style'), ...kids(own, 'list-style')].map((l) => [l.a.name, l]));
  const parents = new Map(kids(own, 'style').map((s) => [s.a.name, s.a['parent-style-name']]));
  const isTitle = (style: string | undefined): boolean => [style, parents.get(style ?? '')].includes('Title');
  const inline = (n: XmlNode): string => {
    let out = '';
    for (const x of n.c) {
      if (typeof x === 'string') { out += x.replace(/\s+/g, ' '); continue; }
      switch (x.n) {
        case 's': out += ' '.repeat(Math.min(200, Number(x.a.c ?? 1))); break;
        case 'tab': out += '\t'; break;
        case 'line-break': out += '\n'; break;
        case 'note': notes.push(blocks(kid(x, 'note-body')).join(' ')); out += `[^${notes.length}]`; break;
        case 'annotation': { const t = blocks(x).join(' ').trim(); const who = textOf(kid(x, 'creator')); if (t) out += ` [comment${who ? ` by ${who}` : ''}: ${t}]`; break; }
        case 'annotation-end': case 'tracked-changes': break;
        case 'a': { const t = inline(x); const to = x.a['xlink:href'] ?? ''; out += /^[a-z]+:/i.test(to) && !t.includes(to) ? `${t} (${to})` : t; break; }
        case 'frame': { const t = frame(x); out += kid(x, 'text-box') || kid(x, 'table') ? `\n${t}\n` : t; break; }
        // a shape with words in it: they are not the ones beside it
        case 'custom-shape': case 'rect': case 'ellipse': case 'circle': case 'polygon': case 'regular-polygon': case 'path': case 'line': case 'connector': case 'caption': case 'g': {
          const t = blocks(x).join('\n');
          if (t.trim()) out += `\n${t}\n`;
          break;
        }
        default: out += inline(x);
      }
    }
    return out;
  };
  const frame = (x: XmlNode): string => {
    if (kid(x, 'text-box')) return blocks(kid(x, 'text-box')).join('\n');
    if (kid(x, 'table')) return blocks(x).join('\n');
    if (kid(x, 'object')) return '[chart or embedded object]';
    if (!kid(x, 'image')) return '';
    pictures++;
    const alt = textOf(kid(x, 'desc')) || textOf(kid(x, 'title'));
    return `[picture${alt ? `: ${alt.replace(/\s+/g, ' ').slice(0, 200)}` : ''}]`;
  };
  /** a level of a list as it counts, or of the chapters */
  const numbered = (levels: XmlNode | undefined, level: number): XmlNode | undefined => kids(levels).find((l) => l.a.level === String(level) && /^(list-level-style-number|outline-level-style)$/.test(l.n) && l.a['num-format']);
  /** the number `c` stands at on this level, as it is written: with the levels above it where they are shown */
  const numberOf = (levels: XmlNode | undefined, c: number[], level: number, end: string): string => {
    const def = numbered(levels, level)!;
    const from = Math.max(1, level - Number(def.a['display-levels'] ?? 1) + 1);
    const text = Array.from({ length: level - from + 1 }, (_, i) => from + i).filter((l) => numbered(levels, l)).map((l) => numberAs(c[l - 1] ?? 1, numbered(levels, l)!.a['num-format'])).join('.');
    return `${def.a['num-prefix'] ?? ''}${text}${def.a['num-suffix'] || end}`;
  };
  const next = (levels: XmlNode | undefined, c: number[], level: number, start?: string): void => {
    c.length = Math.min(c.length, level);
    const begin = Number(numbered(levels, level)?.a['start-value'] ?? 1);
    c[level - 1] = start !== undefined ? Number(start) : c[level - 1] === undefined ? begin : c[level - 1] + 1;
  };
  // the numbers of each list, by its own name and by its style: a later one may go on with them
  const counted = new Map<string, number[]>();
  const outline = all(common, 'outline-style')[0];
  const chapters: number[] = [];
  const heading = (x: XmlNode, no = ''): string => {
    const t = inline(x).trim().replace(/\s*\n\s*/g, ' ');
    const level = Number(x.a['outline-level'] ?? 1);
    if (!no && x.a['is-list-header'] !== 'true' && numbered(outline, level)) {
      next(outline, chapters, level, x.a['restart-numbering'] === 'true' ? x.a['start-value'] ?? '1' : undefined);
      no = numberOf(outline, chapters, level, '');
    }
    return t ? `${'#'.repeat(Math.min(6, level))} ${no ? `${no} ` : ''}${t}` : '';
  };
  /** a list: its lines together, and the headings that are numbered by one */
  const list = (n: XmlNode, depth: number, style = n.a['style-name'] ?? '', c?: number[]): Array<{ line: string; heading?: boolean }> => {
    const levels = listStyles.get(style);
    const before = n.a['continue-list'] ? counted.get(`#${n.a['continue-list']}`) : n.a['continue-numbering'] === 'true' ? counted.get(style) : undefined;
    const at = c ?? [...(before ?? [])];
    if (!c) { counted.set(style, at); if (n.a.id) counted.set(`#${n.a.id}`, at); }
    return kids(n).filter((i) => i.n === 'list-item' || i.n === 'list-header').flatMap((i) => {
      const inner = kids(i).filter((x) => x.n !== 'list');
      const counts = i.n === 'list-item' && inner.length > 0 && !!numbered(levels, depth + 1);
      if (counts) next(levels, at, depth + 1, i.a['start-value']);
      const no = counts ? numberOf(levels, at, depth + 1, '.') : '-';
      const deeper = kids(i, 'list').flatMap((l) => list(l, depth + 1, l.a['style-name'] ?? style, l.a['style-name'] && l.a['style-name'] !== style ? undefined : at));
      if (inner[0]?.n === 'h') return [...inner.map((x, k) => ({ line: x.n === 'h' ? heading(x, k ? '' : counts ? no.replace(/\.$/, '') : '') : blocks({ n: '', a: {}, c: [x] }).join('\n'), heading: true })), ...deeper].filter((l) => l.line);
      const own = inner.flatMap((x) => (x.n === 'p' ? [inline(x)] : blocks({ n: '', a: {}, c: [x] }))).filter((t) => t.trim());
      return [...(own.length ? [{ line: `${'  '.repeat(depth)}${no} ${own.join(' ').trim().replace(/\n/g, `\n${'  '.repeat(depth + 1)}`)}` }] : []), ...deeper];
    });
  };
  const rows = (n: XmlNode): XmlNode[] => kids(n).flatMap((x) => (x.n === 'table-row' ? [x] : /^table-(header-rows|rows|row-group)$/.test(x.n) ? rows(x) : []));
  const blocks = (n: XmlNode | undefined, inCell = false): string[] => {
    const out: string[] = [];
    for (const x of kids(n)) {
      if (x.n === 'h') { const t = heading(x); if (t) out.push(t); }
      else if (x.n === 'p') { const t = inline(x).replace(/^\n+|\n+$/g, ''); if (t.trim()) out.push(isTitle(x.a['style-name']) ? `# ${t.trim()}` : t); }
      else if (x.n === 'list') {
        let open = false;
        for (const l of list(x, 0)) {
          if (open && !l.heading) out[out.length - 1] += `\n${l.line}`;
          else out.push(l.line);
          open = !l.heading;
        }
      }
      else if (x.n === 'table') {
        const cells = rows(x).slice(0, 100_000).map((r) => kids(r).filter((c) => c.n === 'table-cell' || c.n === 'covered-table-cell').flatMap((c) => Array<string>(Math.min(60, Number(c.a['number-columns-repeated'] ?? 1))).fill(blocks(c, true).join('\n'))));
        out.push(inCell ? cells.map((r) => r.join(', ')).join('\n') : table(cells));
      }
      else if (x.n === 'frame') { const t = frame(x); if (t) out.push(t); }
      else if (x.n !== 'tracked-changes' && x.n !== 'creator' && x.n !== 'date' && x.n !== 'forms' && x.n !== 'notes') out.push(...blocks(x, inCell));
    }
    return out;
  };
  const end = (out: string[], size?: string, until?: string): Extracted => {
    if (notes.length) out.push(notes.map((n, i) => `[^${i + 1}]: ${n}`).join('\n'));
    return { text: joined(out), ...(size ? { size } : {}), ...(pictures ? { pictures } : {}), ...(until ? { until } : {}) };
  };

  if (body.n === 'spreadsheet') {
    const sheets = kids(body, 'table');
    const out: string[] = [];
    let left = max;
    let until = '';
    const hidden = new Set(kids(own, 'style').filter((s) => kid(s, 'table-properties')?.a.display === 'false').map((s) => s.a.name));
    for (const s of sheets) {
      const lines: string[] = [];
      const formulas: string[] = [];
      const comments: string[] = [];
      let moreFormulas = 0;
      let width = 0;
      let no = 0;
      for (const r of rows(s)) {
        const times = Number(r.a['number-rows-repeated'] ?? 1);
        const cells: string[] = [];
        let at = 0;
        for (const c of kids(r)) {
          if (c.n !== 'table-cell' && c.n !== 'covered-table-cell') continue;
          const n = Number(c.a['number-columns-repeated'] ?? 1);
          const v = odsValue(c, blocks);
          if (v) for (let i = 0; i < Math.min(n, 1000); i++) cells[at + i] = v;
          const said = kid(c, 'annotation');
          if (said) comments.push(`Comment on ${colName(at)}${no + 1}: ${blocks(said).join(' ').trim()}`);
          if (c.a.formula && v && formulas.length >= 200) moreFormulas++;
          else if (c.a.formula && v) formulas.push(`${colName(at)}${no + 1}: ${c.a.formula.replace(/^\w+:/, '')}`);
          at += n;
        }
        // (the rows below the last one are "repeated" a million times, empty)
        for (let i = 0; cells.length && i < Math.min(times, 1000) && !until; i++) {
          const line = `| ${no + i + 1} | ${Array.from(cells, (c) => cell(c ?? '')).join(' | ')} |`;
          if (left < line.length) { until = `row ${no + i + 1} of sheet ${s.a.name ?? ''}`; break; }
          left -= line.length + 1;
          lines.push(line);
        }
        width = Math.max(width, cells.length);
        no += times;
        if (until) break;
      }
      const head = width ? `| row | ${Array.from({ length: width }, (_, i) => colName(i)).join(' | ')} |\n|${' --- |'.repeat(width + 1)}\n` : '';
      out.push(`## Sheet: ${s.a.name ?? ''}${hidden.has(s.a['style-name']) ? ' (hidden)' : ''}\n\n${lines.length ? head + lines.join('\n') : '(empty)'}${formulas.length || comments.length ? `\n\n${[...(formulas.length ? [`Formulas: ${formulas.join('; ')}${moreFormulas ? ` and ${moreFormulas} more` : ''}`] : []), ...comments].join('\n')}` : ''}`);
      if (until) break;
    }
    return end(out, plural(sheets.length, 'sheet'), until);
  }
  if (body.n === 'presentation') {
    const slides = kids(body, 'page');
    const out: string[] = [];
    const hidden = new Set(kids(own, 'style').filter((s) => kid(s, 'drawing-page-properties')?.a.visibility === 'hidden').map((s) => s.a.name));
    for (const [i, s] of slides.entries()) {
      // (the notes' page has the slide's picture and the page number on it, too)
      const said = kids(kid(s, 'notes'), 'frame').filter((f) => f.a.class === 'notes').map(frame).join('\n').trim();
      const title = kids(s, 'frame').find((f) => f.a.class === 'title');
      const name = title ? frame(title).replace(/\s*\n\s*/g, ' ').trim() : '';
      out.push(`## Slide ${i + 1}${name ? `: ${name}` : ''}${hidden.has(s.a['style-name']) ? ' (hidden)' : ''}`, ...blocks({ ...s, c: s.c.filter((x) => x !== title) }), ...(said ? [`Speaker notes: ${said}`] : []));
    }
    return end(out, plural(slides.length, 'slide'));
  }
  const text = blocks(body);
  const edges = new Set(all(common, 'master-page').flatMap((m) => kids(m)).flatMap((x) => {
    const kind = /^(header|footer)(-first|-left)?$/.exec(x.n)?.[1];
    const t = kind ? blocks(x).join(' / ').replace(/\s*\n\s*/g, ' / ').trim() : '';
    return /\p{L}/u.test(t) ? [`Page ${kind}: ${t}`] : [];
  }));
  return end([...(edges.size ? [[...edges].join('\n')] : []), ...text]);
}

function odsValue(c: XmlNode, blocks: (n: XmlNode) => string[]): string {
  const t = c.a['value-type'];
  if (t === 'date') return (c.a['date-value'] ?? '').replace(/T00:00:00$/, '').replace('T', ' ');
  if (t === 'percentage') return `${tidy(Number(c.a.value) * 100)}%`;
  if (t === 'currency') return `${tidy(Number(c.a.value))} ${c.a.currency ?? ''}`.trim();
  if (t === 'float') return tidy(Number(c.a.value));
  if (t === 'boolean') return (c.a['boolean-value'] ?? '').toUpperCase();
  return blocks({ ...c, c: c.c.filter((x) => typeof x === 'string' || x.n !== 'annotation') }).join('\n');
}
