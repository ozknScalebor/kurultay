// How much there is to draw in an SVG. A few lines can say "draw this ten times" again and again in themselves, and the
// window, which draws it, would never come to an end: what is too much is not drawn (the model gets its text).

/** what is slow to draw counts as so many parts: a blur, and what else a filter does */
const BLUR = 400;
const FILTER = 50;
/** an SVG in an SVG in an SVG … */
const DEEP = 3;

const refsIn = (value) => [...value.matchAll(/url\(\s*["']?#([^"')]+)/g)].map((m) => m[1]);
const LINK = 'http://www.w3.org/1999/xlink';
/** a filter that is said in words (`filter: blur(5px)`), not one of the drawing's own */
const blurs = (style) => /filter\s*:\s*(?!none|url\()[a-z]/i.test(style);

/** a text that stands for another one (`&name;`): how much they come to, all of them – the reader itself would not end */
const ENTITIES = 1_000_000;
function spelledOut(text) {
  let n = 0;
  for (const [, name, , value] of text.matchAll(/<!ENTITY\s+([^\s%]+)\s+(["'])([\s\S]*?)\2/g)) n += value.length * (text.split(`&${name};`).length - 1);
  return n;
}
/** what a data: address holds */
function dataOf(kind, data) {
  try {
    return /;\s*base64/i.test(kind) ? new TextDecoder().decode(Uint8Array.from(atob(data), (c) => c.charCodeAt(0))) : decodeURIComponent(data);
  } catch {
    return data;
  }
}
/** the elements a rule is for (one the search does not take: all) */
function matching(doc, selector) {
  try {
    return doc.querySelectorAll(selector);
  } catch {
    return doc.querySelectorAll('*');
  }
}

/** the rules of its style sheets that name something of it, or are slow to draw */
function styled(doc) {
  const out = [];
  const look = (rules) => {
    for (const r of rules) {
      if (r.cssRules?.length) look(r.cssRules);
      const text = r.selectorText ? r.style.cssText : '';
      const refs = refsIn(text);
      const slow = blurs(text);
      if (refs.length || slow) out.push({ all: matching(doc, r.selectorText), refs, slow });
    }
  };
  for (const s of doc.querySelectorAll('style')) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(s.textContent);
    look(sheet.cssRules);
  }
  return out;
}

/** The parts of an SVG, each as often as it is drawn. */
export function svgParts(text, deep = 0) {
  if (deep > DEEP || spelledOut(text) > ENTITIES) return Infinity;
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const ids = new Map();
  for (const el of doc.querySelectorAll('[id]')) if (!ids.has(el.id)) ids.set(el.id, el);
  const more = new Map();
  for (const { all, refs, slow } of styled(doc)) for (const el of all) more.set(el, { refs: [...(more.get(el)?.refs ?? []), ...refs], slow: slow || !!more.get(el)?.slow });

  /** what an element draws besides itself, and how much it is by itself */
  const look = (el) => {
    const refs = [...(more.get(el)?.refs ?? [])];
    let own = el.localName === 'feGaussianBlur' || more.get(el)?.slow ? BLUR : /^fe[A-Z]/.test(el.localName) ? FILTER : 1;
    // (a mark stands on every point of a line)
    let points = 1;
    for (const a of el.attributes) {
      if (a.name === 'd' || a.name === 'points') points = Math.max(points, (a.value.match(/-?\.?\d[\d.]*/g)?.length ?? 0) / 2);
      if (a.value.includes('url(')) refs.push(...refsIn(a.value));
      if (blurs(a.name === 'style' ? a.value : `${a.name}:${a.value}`)) own = BLUR;
      if (a.localName !== 'href' || (a.namespaceURI && a.namespaceURI !== LINK) || el.localName === 'a') continue;
      const to = a.value.trim();
      if (to.startsWith('#')) refs.push(to.slice(1));
      const inner = /^data:image\/svg\+xml([^,]*),([\s\S]*)$/i.exec(to);
      if (inner) own += svgParts(dataOf(inner[1], inner[2]), deep + 1);
    }
    const to = refs.flatMap((id) => ids.get(id) ?? []);
    const each = to.some((x) => x.localName === 'marker') ? points : 1;
    return { own, each, next: [...el.children, ...to], kids: el.children.length };
  };

  // (step by step: one in another a hundred thousand times would be too deep for a function that calls itself)
  const parts = new Map();
  const open = new Map();
  const stack = doc.documentElement ? [doc.documentElement] : [];
  while (stack.length) {
    const el = stack.at(-1);
    if (parts.has(el)) {
      stack.pop();
    } else if (!open.has(el)) {
      open.set(el, look(el));
      // (one that is open leads back to itself: that is not drawn)
      for (const x of open.get(el).next) if (!open.has(x)) stack.push(x);
    } else {
      const { own, each, next, kids } = open.get(el);
      parts.set(el, next.reduce((n, x, i) => n + (parts.get(x) ?? 0) * (i < kids ? 1 : each), own));
      stack.pop();
    }
  }
  return parts.get(doc.documentElement) ?? 0;
}
