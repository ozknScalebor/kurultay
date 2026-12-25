/**
 * Just enough XML for office files: elements by their name without its prefix (w:p is p), attributes both ways, text
 * with its entities. A DOCTYPE is not read: no entity of the file's own, nothing is fetched from anywhere.
 */
export interface XmlNode {
  n: string;
  a: Record<string, string>;
  c: Array<XmlNode | string>;
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export const unescapeXml = (s: string): string =>
  s.includes('&')
    ? s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e: string) => {
        if (e[0] !== '#') return NAMED[e] ?? all;
        const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
        return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
      })
    : s;

const local = (name: string): string => name.slice(name.indexOf(':') + 1);

function attributes(s: string): Record<string, string> {
  const a: Record<string, string> = {};
  for (const m of s.matchAll(/([^\s=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    const v = unescapeXml(m[2] ?? m[3] ?? '');
    a[m[1]] = v;
    a[local(m[1])] ??= v;
  }
  return a;
}

/**
 * The tags and texts of an XML text, one after the other. `open` may return false: the element is passed over with all
 * that is in it.
 */
export function scanXml(xml: string, on: { open?: (name: string, attrs: () => Record<string, string>, empty: boolean) => boolean | void; close?: (name: string) => boolean | void; text?: (t: string) => void }): void {
  let i = 0;
  let skip = 0;
  while (i < xml.length) {
    const lt = xml.indexOf('<', i);
    if (lt < 0) break;
    if (lt > i && !skip) on.text?.(unescapeXml(xml.slice(i, lt)));
    const c = xml[lt + 1];
    if (c === '!') {
      if (xml.startsWith('<![CDATA[', lt)) {
        const end = xml.indexOf(']]>', lt);
        if (end < 0) throw new Error('the XML ends in the middle');
        if (!skip) on.text?.(xml.slice(lt + 9, end));
        i = end + 3;
        continue;
      }
      if (xml.startsWith('<!--', lt)) {
        const end = xml.indexOf('-->', lt);
        if (end < 0) throw new Error('the XML ends in the middle');
        i = end + 3;
        continue;
      }
      // a DOCTYPE, with the entities it may define in [ ]: passed over
      let depth = 0;
      let j = lt + 2;
      for (; j < xml.length; j++) {
        if (xml[j] === '[') depth++;
        else if (xml[j] === ']') depth--;
        else if (xml[j] === '>' && depth <= 0) break;
      }
      i = j + 1;
      continue;
    }
    if (c === '?') {
      const end = xml.indexOf('?>', lt);
      if (end < 0) throw new Error('the XML ends in the middle');
      i = end + 2;
      continue;
    }
    let gt = xml.indexOf('>', lt);
    // a ">" inside an attribute's value does not end the tag
    while (gt >= 0) {
      const tag = xml.slice(lt, gt);
      if ((tag.split('"').length - 1) % 2 === 0 || !/=\s*"[^"]*$/.test(tag)) break;
      gt = xml.indexOf('>', gt + 1);
    }
    if (gt < 0) throw new Error('the XML ends in the middle');
    i = gt + 1;
    if (c === '/') {
      if (skip) { skip--; continue; }
      if (on.close?.(local(xml.slice(lt + 2, gt).trim())) === false) return;
      continue;
    }
    const empty = xml[gt - 1] === '/';
    if (skip) { if (!empty) skip++; continue; }
    const body = xml.slice(lt + 1, empty ? gt - 1 : gt);
    const sp = body.search(/\s/);
    const name = local(sp < 0 ? body : body.slice(0, sp));
    const go = on.open?.(name, () => (sp < 0 ? {} : attributes(body.slice(sp))), empty);
    if (go === false) { if (!empty) skip = 1; continue; }
    if (empty && on.close?.(name) === false) return;
  }
}

/** the whole of a (not too large) XML text as a tree */
export function parseXml(xml: string): XmlNode {
  const root: XmlNode = { n: '', a: {}, c: [] };
  const stack = [root];
  scanXml(xml, {
    open: (n, attrs) => {
      const node: XmlNode = { n, a: attrs(), c: [] };
      stack.at(-1)!.c.push(node);
      stack.push(node);
      if (stack.length > 2000) throw new Error('the XML is nested too deep');
    },
    close: () => { if (stack.length > 1) stack.pop(); },
    text: (t) => { stack.at(-1)!.c.push(t); },
  });
  if (stack.length > 1) throw new Error('the XML ends in the middle');
  return root;
}

export const kids = (n: XmlNode | undefined, name?: string): XmlNode[] => (n?.c.filter((x) => typeof x !== 'string' && (!name || x.n === name)) ?? []) as XmlNode[];
export const kid = (n: XmlNode | undefined, ...path: string[]): XmlNode | undefined => path.reduce<XmlNode | undefined>((at, name) => at && (at.c.find((x) => typeof x !== 'string' && x.n === name) as XmlNode | undefined), n);
/** every element with this name below a node, in order */
export function all(n: XmlNode | undefined, name: string, out: XmlNode[] = []): XmlNode[] {
  for (const x of n?.c ?? []) {
    if (typeof x === 'string') continue;
    if (x.n === name) out.push(x);
    all(x, name, out);
  }
  return out;
}
/** all text below a node */
export const textOf = (n: XmlNode | undefined): string => (n?.c ?? []).map((x) => (typeof x === 'string' ? x : textOf(x))).join('');
