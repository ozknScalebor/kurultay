// Kurultay desktop window. Plain DOM, no framework: every screen asks the main process for its data
// (window.kurultay.call) and reads it again when the main process says that it changed.

import { DAMAGED, filesIn, filesOf, pictureType, previewOf, seePicture, smallPicture, titleOf, wholePicture, wordsOf } from './files.js';
import { asksPlan, highlight, inline, langLabel, langOfPath, parseDiff, parseJira, parseMarkdown, planSteps } from './markup.js';

const api = window.kurultay;

/** the calls to the core, by method (the UI tests read it: no screen may ask in a loop) */
const CALLS = (window.kurultayCalls = Object.create(null));
async function call(method, params = {}) {
  CALLS[method] = (CALLS[method] ?? 0) + 1;
  const r = await api.call(method, params);
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

// ---------- DOM helpers ----------

/** what an element does (its on… of h): the sidebar's elements stay when it is drawn again, and get those of the new ones (drawOver) */
const DOES = new WeakMap();

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.setAttribute('style', v);
    else if (k.startsWith('on') && typeof v === 'function') {
      el.addEventListener(k.slice(2).toLowerCase(), v);
      DOES.set(el, { ...DOES.get(el), [k.slice(2).toLowerCase()]: v });
    }
    else if (k === 'html') el.innerHTML = v; // only for the static icons below
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  add(el, kids);
  return el;
}

/**
 * The text boxes that are as tall as their text: measured again when a font has loaded – a box measured with
 * the fallback font (wider letters, more lines) kept that height when the app's font came (Windows: a
 * one-line summary in a box of three lines).
 */
const FITS = new Set();
document.fonts?.addEventListener?.('loadingdone', () => {
  for (const ta of FITS) {
    if (ta.isConnected) ta.fit();
    else if (ta.dataset.fitted) FITS.delete(ta);
  }
});

/**
 * A text box as tall as its text (up to `max` px, then it scrolls): when it is shown, when its text
 * changes – typed or set by the app (a review that ends fills its summary) – and when it gets wider
 * or narrower (the window resized, a full screen).
 */
function autosize(ta, max = 520) {
  ta.classList.add('fit');
  let width = -1;
  const fit = () => {
    if (!ta.isConnected) return;
    ta.dataset.fitted = '1';
    // measured from nothing (not from its rows): a short text gets a short box
    ta.style.height = '0px';
    const extra = ta.offsetHeight - ta.clientHeight;
    ta.style.height = `${Math.min(max, ta.scrollHeight + extra)}px`;
  };
  ta.fit = fit;
  ta.addEventListener('input', fit);
  FITS.add(ta);
  new window.ResizeObserver(() => {
    if (ta.clientWidth === width) return;
    width = ta.clientWidth;
    fit();
  }).observe(ta);
  return ta;
}

/**
 * Every select opens the app's own list in place of the system's (on Windows a square one with a blue
 * line): rounded, in the app's colours, the chosen one with a check, a search box when the list is
 * long, the keys of a list (arrows, Home/End, Enter, Esc, a letter). The select stays as it was – its
 * value, its label, its change event – only the list it opens is drawn here.
 */
function selectMenus() {
  let cur = null; // { sel, pop, items: [{ el, o }], at }
  const shown = () => cur.items.filter((x) => !x.el.hidden);
  const mark = (x) => {
    for (const y of cur.items) y.el.classList.toggle('act', y === x);
    cur.at = x;
    x?.el.scrollIntoView({ block: 'nearest' });
  };
  const close = (focus = true) => {
    if (!cur) return;
    const { sel, pop } = cur;
    cur = null;
    pop.remove();
    sel.setAttribute('aria-expanded', 'false');
    if (focus && sel.isConnected) sel.focus();
    // (the sidebar waits for this with its redraw)
    sel.dispatchEvent(new window.Event('shut'));
  };
  const choose = (x) => {
    if (!x || x.o.disabled) return;
    const { sel } = cur;
    close();
    if (sel.value === x.o.value) return;
    sel.value = x.o.value;
    sel.dispatchEvent(new window.Event('input', { bubbles: true }));
    sel.dispatchEvent(new window.Event('change', { bubbles: true }));
  };
  const place = (sel, pop) => {
    const r = sel.getBoundingClientRect();
    pop.style.minWidth = `${Math.max(120, r.width)}px`;
    const h = pop.offsetHeight;
    const w = pop.offsetWidth;
    const below = window.innerHeight - r.bottom - 8;
    const top = below >= h + 6 || r.top - 8 < h + 6 ? Math.min(r.bottom + 6, window.innerHeight - h - 8) : r.top - h - 6;
    pop.style.top = `${Math.max(8, top)}px`;
    pop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8))}px`;
  };
  const open = (sel) => {
    close(false);
    const items = [];
    const item = (o) => {
      const el = h('div', { class: 'selopt', role: 'option', 'aria-selected': String(o.selected), 'aria-disabled': o.disabled ? 'true' : undefined, title: o.title || undefined },
        h('span', { class: 'ck', html: o.selected ? ICON.check : '' }), h('span', { class: 'sv' }, o.textContent));
      const x = { el, o };
      el.addEventListener('mousemove', () => cur?.at !== x && !o.disabled && mark(x));
      el.addEventListener('click', () => choose(x));
      items.push(x);
      return el;
    };
    const rows = [...sel.children].flatMap((c) => c.tagName === 'OPTGROUP'
      ? [h('div', { class: 'selgrp', role: 'presentation' }, c.label), ...[...c.children].filter((o) => !o.hidden).map(item)]
      : c.tagName === 'OPTION' && !c.hidden ? [item(c)] : []);
    const list = h('div', { class: 'selitems' }, rows);
    const none = h('div', { class: 'selnone', hidden: true }, 'Nothing matches');
    const find = items.length > 8 ? h('input', { class: 'selfind', type: 'text', placeholder: 'Find', 'aria-label': 'Find in the list' }) : null;
    const pop = h('div', { class: 'selpop', role: 'listbox', 'aria-label': sel.getAttribute('aria-label') ?? sel.title ?? '' }, find, list, none);
    // a click in the list keeps the focus where it is (the search box, else the select)
    pop.addEventListener('mousedown', (e) => e.target !== find && e.preventDefault());
    find?.addEventListener('input', () => {
      const q = find.value.trim().toLocaleLowerCase('tr');
      for (const x of items) x.el.hidden = !!q && !x.o.textContent.toLocaleLowerCase('tr').includes(q);
      for (const g of list.querySelectorAll('.selgrp')) {
        let n = g.nextElementSibling;
        let any = false;
        for (; n && !n.classList.contains('selgrp'); n = n.nextElementSibling) any ||= !n.hidden;
        g.hidden = !any;
      }
      const vis = shown();
      none.hidden = vis.length > 0;
      mark(vis.find((x) => !x.o.disabled));
    });
    document.body.append(pop);
    cur = { sel, pop, items, at: null };
    sel.setAttribute('aria-expanded', 'true');
    place(sel, pop);
    mark(items.find((x) => x.o.selected) ?? items.find((x) => !x.o.disabled));
    find?.focus();
  };
  const step = (d) => {
    const vis = shown().filter((x) => !x.o.disabled);
    if (!vis.length) return;
    const i = vis.indexOf(cur.at);
    mark(d === 'first' ? vis[0] : d === 'last' ? vis[vis.length - 1] : vis[Math.max(0, Math.min(vis.length - 1, (i < 0 ? -1 : i) + d))]);
  };
  const usable = (sel) => sel?.tagName === 'SELECT' && !sel.disabled && !sel.multiple && !(sel.size > 1);
  document.addEventListener('mousedown', (e) => {
    if (cur && !cur.pop.contains(e.target) && e.target !== cur.sel) close(false);
    const sel = e.target.closest?.('select');
    if (e.button !== 0 || !usable(sel)) return;
    e.preventDefault();
    if (cur?.sel === sel) return close();
    sel.focus();
    open(sel);
  }, true);
  document.addEventListener('keydown', (e) => {
    if (cur) {
      if (!cur.sel.isConnected) return close(false);
      const k = e.key;
      const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
      if (k === 'Escape') { stop(); close(); }
      else if (k === 'Tab') close(false);
      else if (k === 'ArrowDown' || k === 'ArrowUp') { stop(); step(k === 'ArrowDown' ? 1 : -1); }
      else if ((k === 'Home' || k === 'End') && document.activeElement !== cur.pop.querySelector('.selfind')) { stop(); step(k === 'Home' ? 'first' : 'last'); }
      else if (k === 'Enter') { stop(); choose(cur.at); }
      else if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && !cur.pop.querySelector('.selfind')) {
        // a letter: the next item that starts with it
        stop();
        const vis = shown().filter((x) => !x.o.disabled);
        const from = vis.indexOf(cur.at);
        const l = k.toLocaleLowerCase('tr');
        const hit = [...vis.slice(from + 1), ...vis.slice(0, from + 1)].find((x) => x.o.textContent.trim().toLocaleLowerCase('tr').startsWith(l));
        if (hit) mark(hit);
      }
      return;
    }
    const sel = e.target;
    if (!usable(sel)) return;
    if (e.key === ' ' || e.key === 'Enter' || e.key === 'F4' || (e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp'))) {
      e.preventDefault();
      open(sel);
    }
  }, true);
  // the page moves under the list (a scroll, another screen, the window resized or left): it closes
  document.addEventListener('scroll', (e) => cur && !cur.pop.contains(e.target) && close(false), true);
  for (const moved of ['screenleave', 'resize', 'blur']) window.addEventListener(moved, () => close(false));
}

/** Replace the children (arrays of nodes are flattened, unlike replaceChildren). */
function set(el, ...kids) {
  el.replaceChildren();
  return add(el, kids);
}

function add(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k === null || k === undefined || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
  return el;
}

const ICON = {
  // the mark: a K on a rounded square in the text colour (the ground's colour inside)
  logo: '<svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true"><rect x="1" y="1" width="24" height="24" rx="7" fill="currentColor"/><path d="M9.5 18V8M9.5 13l6.5-5M9.5 13l6.5 5" fill="none" stroke="var(--bg)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  // the places: plain line icons in the text colour
  home: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  folderbig: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>',
  goal: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M13.4 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7.4"/><path d="M2 6h4"/><path d="M2 10h4"/><path d="M2 14h4"/><path d="M2 18h4"/><path d="M21.378 5.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z"/></svg>',
  ask: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/></svg>',
  issues: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 10.5V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12.5"/><path d="m9 11 3 3L22 4"/></svg>',
  queue: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 7.5V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3.5"/><path d="M16 2v4"/><path d="M8 2v4"/><path d="M3 10h5"/><path d="M17.5 17.5 16 16.3V14"/><circle cx="16" cy="16" r="6"/></svg>',
  // a merge request: a branch that joins another
  review: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M13 6h3a2 2 0 0 1 2 2v7"/><line x1="6" x2="6" y1="9" y2="21"/></svg>',
  // a local review: the computer (Lucide, ISC)
  laptop: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9"/><path d="M4 16h16l1.28 2.55a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45Z"/></svg>',
  skills: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/><path d="M20 3v4"/><path d="M22 5h-4"/><path d="M4 17v2"/><path d="M5 18H3"/></svg>',
  // a bug (Lucide, ISC): the bug report button beside Settings
  bug: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="m8 2 1.88 1.88"/><path d="M14.12 3.88 16 2"/><path d="M9 7.13v-1a3.003 3.003 0 1 1 6 0v1"/><path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6"/><path d="M12 20v-9"/><path d="M6.53 9C4.6 8.8 3 7.1 3 5"/><path d="M6 13H2"/><path d="M3 21c0-2.1 1.7-3.9 3.8-4"/><path d="M20.97 5c0 2.1-1.6 3.8-3.5 4"/><path d="M22 13h-4"/><path d="M17.2 17c2.1.1 3.8 1.9 3.8 4"/></svg>',
  settings: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>',
  pencil: '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/></svg>',
  up: '<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="m18 15-6-6-6 6"/></svg>',
  down: '<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>',
  // the fold of a panel: a short, heavier chevron (turned by CSS when open)
  fold: '<svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m6.5 14.5 5.5-5.5 5.5 5.5"/></svg>',
  // a menu's group: its own menu opens at its right
  right: '<svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>',
  // the folded right bar: a chevron that points where the bar opens
  left: '<svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m15 6-6 6 6 6"/></svg>',
  plus: '<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M12 5v14"/></svg>',
  refresh: '<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg>',
  folder: '<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>',
  send: '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 7-7 7 7"/><path d="M12 19V5"/></svg>',
  check: '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
  trash: '<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/></svg>',
  // the size of a work log: as tall as the window, and back
  maximize: '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" x2="14" y1="3" y2="10"/><line x1="3" x2="10" y1="21" y2="14"/></svg>',
  minimize: '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" x2="21" y1="10" y2="3"/><line x1="3" x2="10" y1="21" y2="14"/></svg>',
  x: '<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
  // the bars: a panel with its side marked
  panelLeft: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/></svg>',
  panelRight: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/></svg>',
  search: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>',
  copy: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect width="13" height="13" x="9" y="9" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  terminal: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="m7 11 2-2-2-2"/><path d="M11 13h4"/><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/></svg>',
  folderPlus: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 10v6"/><path d="M9 13h6"/><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>',
  dots: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>',
  lock: '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
  clock: '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>',
  comment: '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"/><path d="M12 8v6"/><path d="M9 11h6"/></svg>',
  file: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/></svg>',
  fileText: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/></svg>',
  attach: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M8 12h8"/><path d="M12 8v8"/></svg>',
};
const icon = (name, cls) => h('span', { class: cls, html: ICON[name], style: 'display:inline-flex' });

let toastTimer;
function toast(text, fail = false) {
  document.querySelector('.toast')?.remove();
  const t = h('div', { class: `toast${fail ? ' fail' : ''}`, role: fail ? 'alert' : 'status' }, text);
  document.body.append(t);
  placeToast(t);
  // again once the screen has settled (a screen still being drawn moved its buttons under it)
  window.setTimeout(() => t.isConnected && placeToast(t), 300);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.remove(), fail ? 9000 : 4000);
}

/**
 * Where a message shows: the first of a few places where it covers nothing to press or write in (a button, a link, a
 * box) – the top in the middle, the upper right (left of the bar's toggle), the lower right, the bottom in the middle,
 * the upper left of the screen, its middle; none free: the top in the middle. (Fixed at the lower right, it covered Send and the right bar's last links.)
 */
/**
 * What can be pressed or written in and is on the screen now: its middle is it (or in it) – a button scrolled out of
 * its list, or behind a window, is not (one scrolled out sent a message to a worse place).
 */
function shownControls() {
  return [...document.querySelectorAll('button, a[href], textarea, input, select')].filter((e) => !e.closest('.toast') && e.checkVisibility?.() !== false).map((e) => {
    const r = e.getBoundingClientRect();
    if (!r.width || !r.height || r.bottom <= 0 || r.right <= 0 || r.top >= window.innerHeight || r.left >= window.innerWidth) return null;
    const x = Math.min(Math.max(r.left + r.width / 2, 0), window.innerWidth - 1);
    const y = Math.min(Math.max(r.top + r.height / 2, 0), window.innerHeight - 1);
    const at = document.elementFromPoint(x, y);
    return at && (at === e || e.contains(at)) ? r : null;
  }).filter(Boolean);
}

function placeToast(t) {
  const PLACES = [
    { left: '50%', top: 'calc(var(--tbh, 0px) + 12px)', transform: 'translateX(-50%)' },
    { right: 'calc(var(--wco, 0px) + 64px)', top: 'calc(var(--tbh, 0px) + 12px)' },
    { right: '20px', bottom: '20px' },
    { left: '50%', bottom: '20px', transform: 'translateX(-50%)' },
    { left: 'calc(var(--sidew, 300px) + 20px)', top: 'calc(var(--tbh, 0px) + 12px)' },
    { left: '50%', top: '45%', transform: 'translate(-50%, -50%)' },
  ];
  const things = shownControls();
  const free = () => {
    const b = t.getBoundingClientRect();
    return !things.some((r) => r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top);
  };
  for (const p of PLACES) {
    Object.assign(t.style, { left: '', right: '', top: '', bottom: '', transform: '', ...p });
    if (free()) return;
  }
  Object.assign(t.style, { left: '', right: '', top: '', bottom: '', transform: '', ...PLACES[0] });
}

// a step of the window that failed with nobody to hear it: said (it did nothing, silently) – still reported as an
// error of the page, so a test sees it
window.addEventListener('unhandledrejection', (e) => {
  const m = e.reason instanceof Error ? e.reason.message : String(e.reason ?? '');
  if (m) toast(m, true);
});

/** the buttons whose action runs, and whether their screen closed them meanwhile (setClosed) */
const ACTING = new WeakMap();

/** Run an action of a button: the button waits, an error is shown. */
async function act(btn, fn) {
  if (btn) {
    btn.disabled = true;
    ACTING.set(btn, false);
  }
  try {
    return await fn();
  } catch (e) {
    toast(e.message || String(e), true);
  } finally {
    if (btn) {
      btn.disabled = ACTING.get(btn) ?? false;
      ACTING.delete(btn);
    }
  }
}

/**
 * Close a button that stays on its screen, or open it. One whose action runs waits for its end, and is then as the screen
 * said: the action reads the screen again, and what that closed was open again right after.
 */
function setClosed(btn, closed) {
  if (ACTING.has(btn)) ACTING.set(btn, closed);
  else btn.disabled = closed;
}

/**
 * The Stop of a work that runs. The press is seen at once, also when the core is busy and answers late, and the button
 * says "Stopping …" until the work has ended. `stopping`: the core says that it stops; `fn`: stops it and reads the
 * screen again.
 */
const STOPPING = 'Stopping …';
function stopBtn(stopping, fn, { label = 'Stop', ...attrs } = {}) {
  const press = async () => {
    b.textContent = STOPPING;
    await act(b, fn);
    b.textContent = label;
  };
  const b = h('button', { class: 'btn small danger', type: 'button', ...attrs, disabled: stopping || undefined, onclick: (e) => {
    e.stopPropagation();
    void press();
  } }, stopping ? STOPPING : label);
  // a work that goes on draws its screen anew, also between the press and the release of the mouse: the browser makes no
  // click of that, and Stop was not heard
  b.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    const at = b.getBoundingClientRect();
    const over = new window.AbortController();
    for (const end of ['pointerup', 'pointercancel']) window.addEventListener(end, (u) => {
      over.abort();
      if (end === 'pointerup' && !b.isConnected && u.clientX >= at.left && u.clientX <= at.right && u.clientY >= at.top && u.clientY <= at.bottom) void press();
    }, { capture: true, signal: over.signal });
  });
  return b;
}

const debounce = (fn, ms) => {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
};

/**
 * At most once in `ms`: the first change is shown at once, the ones after it together when the time is up. While an
 * agent works its steps come every few hundred ms – a wait for quiet (debounce) read the side panel again at each.
 */
const throttle = (fn, ms) => {
  let last = 0;
  let timer;
  return () => {
    if (timer) return;
    const wait = last + ms - Date.now();
    if (wait <= 0) {
      last = Date.now();
      fn();
      return;
    }
    timer = setTimeout(() => {
      timer = undefined;
      last = Date.now();
      fn();
    }, wait);
  };
};

/**
 * One at a time: asked again while it runs, it runs once more when it is done – however often it was asked. The changes
 * of a working agent come faster than a long conversation can be read; read at each, the reads piled up and the window
 * did nothing else.
 */
const oneAtATime = (fn) => {
  let running;
  let next;
  const run = () => {
    const mine = Promise.resolve().then(fn).finally(() => { if (running === mine) running = undefined; });
    return (running = mine);
  };
  return () => {
    if (!running) return run();
    return (next ??= running.catch(() => undefined).then(() => {
      next = undefined;
      return run();
    }));
  };
};

/**
 * Parts of a screen that are read again and again: each is made once and made anew only when what it shows (`sig`)
 * changed. A part that stays keeps its hover, its selection, its scroll and a click that has begun on it – and costs
 * nothing, however long it is.
 */
function partsOf() {
  const made = new Map();
  return (name, sig, make) => {
    const had = made.get(name);
    if (had && had.sig === sig) return had.node;
    const node = make();
    made.set(name, { sig, node });
    return node;
  };
}

/**
 * The progress of a review, or of its comments being sent, with its Stop: one place that stays while the work goes on.
 * Its words are written anew at every step; Stop – pressed just now, or with the focus on it – is the same button.
 */
function runProgress(stop) {
  const part = partsOf();
  const card = h('section', { class: 'card rvrun', role: 'status', 'aria-label': 'Review progress' });
  /** how long it waits for what it waits for now (not read out each second); counted as long as it is on the screen */
  const waited = h('span', { class: 'muted', 'aria-hidden': 'true', 'data-waited': '' });
  let since;
  let clock;
  const count = () => setText(waited, since ? forSeconds(since) : '');
  const tick = () => {
    if (since && card.isConnected) return count();
    clock = window.clearInterval(clock);
  };
  return ({ what, title, notes, activity, now, stopping, publishing }) => {
    card.toggleAttribute('data-publishing', !!publishing);
    since = stopping ? undefined : now?.at;
    count();
    clock ??= window.setInterval(tick, 1000);
    return setInPlace(card,
      setInPlace(part('head', '', () => h('div', { class: 'rvphase' })),
        part('mark', what, () => mark('running', what)), part('title', title, () => h('b', {}, title)),
        part('notes', notes.join(''), () => h('small', {}, notes.map((n) => ` · ${n}`))),
        part('grow', '', () => h('span', { class: 'grow' })), part('stop', String(!!stopping), () => stopBtn(stopping, stop))),
      activity?.length ? part('activity', JSON.stringify(activity), () => h('div', { class: 'rvact mono' }, activity.map((a) => h('div', {}, a)))) : null,
      since ? setInPlace(part('now', '', () => h('div', { class: 'rvnow mono' })), part('nowWhat', now.what, () => h('span', {}, `${now.what} …`)), waited) : null);
  };
}
/** … of a review as it goes on (`rv`: what it has so far) */
const reviewNotes = (rv) => [rv.steps ? plural(rv.steps, 'step') : '', rv.findings.length ? `${plural(rv.findings.length, 'finding')} so far` : ''].filter(Boolean);

/** how long it is since then: 1m 20s */
function forSeconds(since) {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(since)) / 1000));
  return `${s >= 60 ? `${Math.floor(s / 60)}m ` : ''}${s % 60}s`;
}

/** set the text of an element, only when it is another one */
const setText = (el, text) => { if (el.textContent !== text) el.textContent = text; };

const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * The log `next`, with the steps it has in common with `prev` being the same objects: what is drawn is kept per step
 * (a step's lines are coloured once, not at every step that comes after it).
 */
function sameSteps(prev, next) {
  if (!prev || !next || prev === next) return next;
  return { ...next, stages: next.stages.map((st) => {
    const old = prev.stages.find((x) => x.id === st.id)?.lines ?? [];
    return { ...st, lines: st.lines.map((l, i) => {
      const o = old[i];
      return o && (o === l || (o.t === l.t && o.k === l.k && o.what === l.what && !o.dim === !l.dim && o.link === l.link && sameList(o.logs, l.logs))) ? o : l;
    }) };
  }) };
}

const relTime = (iso) => {
  if (!iso) return '';
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
};
/** … as it is shown: it moves on while the window stays open, whatever it stands on is drawn again or not (`say`: in which words) */
const since = (iso, say = relTime) => (iso ? h('span', { 'data-since': iso, 'data-short': say === ago }, say(iso)) : '');
window.setInterval(() => {
  for (const el of document.querySelectorAll('[data-since]')) setText(el, (el.dataset.short === undefined ? relTime : ago)(el.dataset.since));
}, 10_000);

const STATE = {
  assigned: ['Assigned', 's-nochange'],
  running: ['Running', 's-running'],
  // Manual: the agent waits for you in its conversation
  yours: ['Your turn', 's-waiting'],
  waiting: ['Waiting', 's-waiting'],
  paused: ['Paused', 's-paused'],
  mr: ['Merge request', 's-mr'],
  // its merge request was merged (its work tree went, or says why it stayed)
  merged: ['Merged', 's-mr'],
  // closed without a merge request: its commits went straight to a branch, or are only committed
  done: ['Done', 's-mr'],
  failed: ['Failed', 's-failed'],
  nochange: ['No change', 's-nochange'],
};
const DOT = { assigned: 'var(--dim)', running: 'var(--cyan)', yours: 'var(--orange)', waiting: 'var(--text2)', paused: 'var(--yellow)', mr: 'var(--green)', merged: 'var(--green)', done: 'var(--green)', failed: 'var(--red)', nochange: 'var(--dim)' };

/** One look at the state of a piece of work: green done, orange running, red failed, hollow waiting. */
const MARKS = { done: 'done', running: 'running', failed: 'failed', waiting: 'waiting' };
const MARK_WORD = { done: 'done', running: 'running', failed: 'failed', waiting: 'waiting' };
const jiraMark = (state) => ({ assigned: 'waiting', running: 'running', yours: 'waiting', waiting: 'waiting', paused: 'waiting', mr: 'done', merged: 'done', done: 'done', nochange: 'done', failed: 'failed' })[state] ?? 'waiting';
const sessionMark = (x) => (x.status === 'running' ? 'running' : x.status === 'done' ? 'done' : x.status === 'failed' ? 'failed' : 'waiting');
const mark = (m, what) => h('span', { class: `smark ${MARKS[m]}`, role: 'img', 'aria-label': MARK_WORD[m], title: `${what}: ${MARK_WORD[m]}` });
const usageColor = (pct) => (pct >= 90 ? 'var(--red)' : pct >= 60 ? 'var(--orange)' : 'var(--green)');

// ---------- app state ----------

const app = document.getElementById('app');
const S = { info: null, status: null, projects: [], jira: null, queue: null, asks: null, skills: null, reviews: null, screen: null, refreshing: false };

function route() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  return { name: parts[0] || 'new', arg: parts.slice(1).join('/') };
}

/**
 * Whether the person is still on the screen made for the address of now – asked after a call it waited for, before it goes
 * on to another one. (An address that was just chosen has no screen yet: this one is still on the page, for a moment.)
 */
function stillHere(el) {
  const at = location.hash;
  return () => el.isConnected && location.hash === at;
}

/** The size of the work area's text: percent of the default (Settings › Editor). */
function setTextSize(n) {
  document.documentElement.style.setProperty('--ts', String((Number(n) || 100) / 100));
}

function setTheme(t) {
  document.documentElement.dataset.theme = t === 'light' ? 'light' : 'dark';
  // the window's title bar too
  void api.theme?.(t)?.catch?.(() => undefined);
}

// ---------- the sidebar: the places on top, the panel of each place, the models at the bottom ----------

const side = h('nav', { class: 'side', 'aria-label': 'Kurultay' });

/** The place a route belongs to: the icon that is on, and what the panel shows. */
function place(r = route()) {
  if (r.name === 'new') return r.arg ? 'projects' : 'home';
  // a session is its project's: Projects shows it, as Jira shows an issue and Review a review
  if (r.name === 's' || r.name === 'projects') return 'projects';
  return ['jira', 'queue', 'review', 'ask', 'skills', 'settings'].includes(r.name) ? r.name : 'home';
}

/** The places beside the sessions (the logo and New session lead back to them). */
const PLACES = [
  ['home', '#/new', 'home', 'Home'],
  ['projects', '#/projects', 'folderbig', 'Projects'],
  ['jira', '#/jira', 'issues', 'Jira'],
  ['queue', '#/queue', 'queue', 'Queue'],
  ['review', '#/review', 'review', 'Review'],
  ['ask', '#/ask', 'ask', 'Ask'],
  ['skills', '#/skills', 'skills', 'Skills'],
];

/** `drawn`: called once the panel is drawn – that does not wait for a Jira that takes long. */
async function loadSide(refreshJira = false, drawn) {
  const p = place();
  // the merge requests come from the GitLab server (many pages may take seconds): read when the Review
  // place is open, and drawn when they come – the rest of the panel does not wait for them
  const reviewsNow = p === 'review' && reviewFilter.get().source !== 'local';
  const reviews = reviewsNow
    ? call('reviews.list', { refresh: refreshJira })
        .catch((e) => ({ configured: true, items: [], error: e.message }))
        .then((r) => {
          S.reviews = r;
          renderSide();
          // (Review with none chosen counts them; the panel's list came after it was drawn)
          S.screen?.counts?.();
        })
    : undefined;
  // (each is kept as it comes: a look that waited long for one of them does not put back what the others were then)
  const get = (name, method, params, none) => call(method, params).catch(none).then((v) => { S[name] = v; });
  const jira = get('jira', 'jira.list', { refresh: refreshJira }, (e) => ({ configured: false, issues: [], error: e.message }));
  const rest = Promise.all([
    get('status', 'status.get', undefined, () => null),
    get('projects', 'projects.list', undefined, () => []),
    get('queue', 'jira.queue', undefined, () => null),
    p === 'ask' ? get('asks', 'ask.list', undefined, () => null) : null,
    p === 'skills' ? get('skills', 'skills.all', undefined, () => null) : null,
    p === 'review' && reviewFilter.get().source === 'local' ? get('local', 'local.list', undefined, () => []) : null,
    get('reviewing', 'reviews.now', undefined, () => null),
  ]);
  const draw = () => {
    renderSide();
    S.screen?.status?.();
    drawn?.();
  };
  await rest;
  // a Jira that takes long: the rest – the sessions, what runs – is shown without it
  if (await Promise.race([jira.then(() => false), new Promise((r) => setTimeout(() => r(true), 150))])) {
    S.jira ??= { configured: true, issues: [], reading: true };
    draw();
    await jira;
  }
  draw();
  await reviews;
}

/** While the models are tested no new work starts: the boxes are closed, and say so. */
const WAIT_TEST = 'The models are being tested – you can write when the test is done …';
const testingNow = () => !!S.status?.testing;

/** The panel's head: its name, an action or two, and the button that folds it. */
function panelHead(title, ...actions) {
  return h('div', { class: 'logo' }, h('div', { class: 'ptitle' }, title), h('span', { class: 'acts' }, ...actions));
}

/**
 * The line over a group: a click folds the group or opens it again (its rows are drawn only while !SHUT.has(key)).
 * `open` – shown open whatever was folded: a search shows all it finds.
 */
function foldHead(key, { cls, name, open = false, data = {} }, ...content) {
  const shown = open || !SHUT.has(key);
  return h('button', { type: 'button', class: `foldhead ${cls}`, 'data-fold': key, ...data, 'aria-expanded': String(shown), title: `${shown ? 'Hide' : 'Show'} ${name}`, disabled: open, onclick: () => {
    SHUT.toggle(key);
    renderSide();
    // drawn again: the keyboard stays on it
    [...side.querySelectorAll('[data-fold]')].find((b) => b.dataset.fold === key)?.focus({ preventScroll: true });
  } }, ...content, h('span', { class: 'grow' }), open ? null : h('span', { class: 'foldmark', 'aria-hidden': 'true' }, icon('right')));
}

/** Where an issue stands in the lists: in work (also queued, paused, your turn), waiting to be started, or done. */
function jiraGroup(i) {
  if (['running', 'yours', 'paused'].includes(i.state) || (S.queue?.items ?? []).some((y) => !y.review && y.key === i.key)) return 'work';
  // assigned to you but not handed over: waiting for you to hand it over
  return i.state === 'waiting' || i.state === 'assigned' ? 'waiting' : 'done';
}
const JIRA_GROUPS = [['work', 'In work'], ['waiting', 'Waiting'], ['done', 'Done']];

function jiraItems(r, list) {
  const place = (i) => (i.state === 'running' ? undefined : (S.queue?.items ?? []).find((y) => !y.review && y.key === i.key)?.position);
  return list.map((i) => h('a', { class: `item${r.name === 'jira' && r.arg === i.key ? ' on' : ''}`, href: `#/jira/${encodeURIComponent(i.key)}` }, mark(place(i) ? 'waiting' : jiraMark(i.state), i.key), h('span', { class: 'txt' }, h('span', { class: 'key' }, i.key), h('span', { class: 't' }, i.title)), i.comments ? h('span', { class: 'badge', 'data-comments': String(i.comments), title: `${plural(i.comments, 'comment')} on its ${requestWord()} not answered – Fix with AI in Review` }, String(i.comments)) : null, h('span', { class: 'st', style: place(i) ? undefined : `color:${DOT[i.state]}` }, place(i) ? `queued #${place(i)}` : i.state === 'mr' ? 'MR' : i.state)));
}

function jiraSection(r, refreshBtn, all) {
  const jira = S.jira ?? { issues: [] };
  const open = jira.issues.filter((i) => ['running', 'yours', 'waiting', 'paused'].includes(i.state)).length;
  return [
    h('div', { class: 'head' }, h('a', { href: '#/jira', class: r.name === 'jira' && !r.arg ? 'on' : '' }, h('span', {}, 'Jira'), h('span', { class: 'badge' }, String(open))), refreshBtn),
    jira.configured
      ? [
          // not reached: when it was tried, why (in plain words), and the issues of the last look – not "no issue"
          h('div', { class: 'sub' }, jira.fetchedAt ? [jira.error ? 'tried ' : 'refreshed ', since(jira.fetchedAt)] : 'reading …'),
          jira.error ? h('div', { class: 'note', style: 'color:var(--red)', title: jira.error }, jira.error.slice(0, 140)) : null,
          JIRA_GROUPS.map(([g, label]) => {
            const its = (all ? jira.issues : jira.issues.slice(0, 8)).filter((i) => jiraGroup(i) === g);
            const key = `jira:${g}`;
            return its.length ? [foldHead(key, { cls: 'day', name: label, data: { 'data-group': g } }, `${label} `, h('span', { class: 'badge' }, String(its.length))), SHUT.has(key) ? null : jiraItems(r, its)] : null;
          }),
          jira.issues.length || jira.error || jira.reading ? null : h('div', { class: 'note' }, 'No issue waits for you.'),
        ]
      : h('div', { class: 'note' }, 'Jira is not set up – ', h('a', { href: '#/settings/jira' }, 'Settings › Jira')),
  ];
}

/** a project in the panel shows its newest sessions; all of them on a click (kept by its path) */
const TREE_SESSIONS = 12;
const allSessions = new Set();

/** The groups the person closed in the panels (by a key such as `projects:<path>`): remembered for the next start. */
const SHUT = (() => {
  const KEY = 'kurultay.shut';
  let shut = new Set();
  try {
    shut = new Set(JSON.parse(window.localStorage.getItem(KEY) ?? '[]'));
  } catch { /* nothing kept: all open */ }
  return {
    has: (key) => shut.has(key),
    toggle(key) {
      if (!shut.delete(key)) shut.add(key);
      try { window.localStorage.setItem(KEY, JSON.stringify([...shut])); } catch { /* per viewer only */ }
    },
  };
})();

/** A project with its sessions (each can be deleted); its chevron closes and opens them. */
function projectTree(r, p, opts = {}) {
  const key = `projects:${p.path}`;
  const shut = SHUT.has(key);
  const chosen = (x) => r.name === 's' && r.arg === x.id;
  // (the session on the screen is in the list also when it is an older one)
  const shown = shut ? [] : p.sessions.filter((x, i) => i < TREE_SESSIONS || allSessions.has(p.path) || chosen(x));
  const more = shut ? 0 : p.sessions.length - shown.length;
  // one row is marked: the open session's – the project's own only for its page, or while it is closed over that session
  const on = opts.on || (shut && p.sessions.some(chosen));
  return h('div', { 'data-row': p.path },
    h('div', { class: `proj${on ? ' on' : ''}`, title: p.path },
      opts.link ? h('a', { class: 'pl', href: `#/projects/${encodeURIComponent(p.path)}` }, icon('folder'), h('span', { class: 'nm' }, p.name)) : [icon('folder'), h('span', { class: 'nm' }, p.name)],
      h('button', { class: 'iconbtn', title: `New session in ${p.name}`, 'aria-label': `New session in ${p.name}`, onclick: () => (location.hash = `#/new/${encodeURIComponent(p.path)}`) }, icon('plus')),
      h('button', { class: 'iconbtn del', title: `Delete ${p.name} from Kurultay`, 'aria-label': `Delete project ${p.name}`, onclick: (e) => removeProject(e.currentTarget, p) }, icon('trash')),
      p.sessions.length ? h('button', { class: 'pfold', type: 'button', title: shut ? `Show the sessions (${p.sessions.length})` : 'Hide the sessions', 'aria-label': `Sessions of ${p.name}`, 'aria-expanded': String(!shut), onclick: () => { SHUT.toggle(key); renderSide(); } }, h('span', { class: 'foldmark', 'aria-hidden': 'true' }, icon('right'))) : null),
    shown.map((x) => h('div', { class: `sess${chosen(x) ? ' on' : ''}`, 'data-row': x.id },
      h('a', { href: `#/s/${encodeURIComponent(x.id)}`, title: x.title }, mark(sessionMark(x), x.title), h('span', {}, x.title)),
      h('button', { class: 'iconbtn del', title: 'Delete this session', 'aria-label': `Delete session ${x.title}`, onclick: (e) => removeSession(e.currentTarget, x) }, icon('trash')))),
    more ? h('button', { class: 'smore', type: 'button', 'aria-label': `Show ${more} more of ${p.name}`, onclick: () => { allSessions.add(p.path); renderSide(); } }, `${more} more`) : null,
  );
}

/** The days of a list, newest first: Today, Yesterday, then the date. */
function dayOf(iso) {
  const d = new Date(iso);
  const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(new Date()) - start(d)) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** the agents by id (Settings › Agent) */
const AGENT_TITLES = { opencode: 'OpenCode', qwen: 'Qwen Code', claude: 'Claude Code' };
const TAG_NAMES = { analysis: 'Analysis', planning: 'Planning', coding: 'Coding', build: 'Build', testing: 'Testing', formatting: 'Formatting', review: 'Review', deliver: 'Deliver', general: 'General' };

/** the list of another place was opened: the row of what is open is still to be brought in sight */
let sideFind = false;

/** the list or box of the sidebar the user is in: it waits with its redraw until that is left (a redraw would close an open list) */
let sideWaits = null;

/** The search of the sessions list: open, what it looks for, and whether it was opened just now (only then it takes the focus). */
const SEARCH = { open: false, text: '', opened: false };
function closeSearch() {
  SEARCH.open = false;
  SEARCH.text = '';
  side.querySelector('.sfind')?.blur();
  renderSide();
}

/** what the mouse button is down on: a redraw now could take it from under the pointer, and its click would be lost */
let pressed = null;
/** the sidebar is drawn once what was pressed in it has had its click */
let sidePressed = false;
/** the press began in the search: text selected from there to outside it is no click elsewhere */
let pressedInSearch = false;
window.addEventListener('pointerdown', (e) => {
  pressed = e.target;
  pressedInSearch = !!e.target.closest?.('.sfindrow');
}, true);
const RELEASED = ['pointerup', 'pointercancel'];
for (const end of RELEASED) window.addEventListener(end, () => (pressed = null), true);
// let go of where the page does not hear it (another window came in front): the press is over, too
window.addEventListener('pointermove', (e) => pressed && !e.buttons && window.dispatchEvent(new window.PointerEvent('pointercancel')), true);
/** `draw`, once no mouse button is down: what was pressed has had its click then */
function whenReleased(draw) {
  const done = () => {
    for (const end of RELEASED) window.removeEventListener(end, done, true);
    setTimeout(draw, 0);
  };
  if (!pressed) done();
  else for (const end of RELEASED) window.addEventListener(end, done, true);
}
// a click elsewhere closes the search, once the click has done its own work (its button opens and closes it itself)
window.addEventListener('click', (e) => {
  const inside = pressedInSearch || e.target.closest?.('.sfindrow, [data-search]');
  pressedInSearch = false;
  if (SEARCH.open && !inside) setTimeout(() => SEARCH.open && closeSearch(), 0);
}, true);

/** the Done group shows its newest; all of them on a click */
let allDone = false;

/** A short age: 1m, 3h, yday, 4d. */
function ago(iso) {
  if (!iso) return '';
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return s < 172800 ? 'yday' : `${Math.floor(s / 86400)}d`;
}

const mrNumber = (url) => (/\/merge_requests\/(\d+)/.exec(url ?? '')?.[1] ? `!${/\/merge_requests\/(\d+)/.exec(url)[1]}` : undefined);

/**
 * Everything Kurultay works on, in one list: the sessions of every project, the Jira issues and the
 * reviews – In work (running, queued, paused, waiting for an answer; by kind, see WORK_KINDS) and Done – each with
 * its project and branch, its issue or merge request, and when it last moved. A Jira issue not started is no work yet: it is in Jira's own list only.
 */
/**
 * The key that sends a message (Settings › Editor › Send with): Enter – the default, Shift+Enter makes a
 * new line – or Ctrl+Enter, with Enter for a new line. Ctrl+Enter sends either way; a key that only
 * finishes a word of an input method (Japanese, Chinese …) never sends.
 */
function isSendKey(e) {
  if (e.key !== 'Enter' || e.isComposing) return false;
  if (e.ctrlKey || e.metaKey) return true;
  return S.info?.sendKey !== 'ctrl-enter' && !e.shiftKey && !e.altKey;
}
const sendHint = () => (S.info?.sendKey !== 'ctrl-enter' ? 'Enter sends · Shift+Enter new line' : 'Ctrl+Enter sends');

function workRows(r) {
  const rows = [];
  const queue = S.queue?.items ?? [];
  // issues that are done while their conversation goes on: that is their row then
  const goOn = new Set();
  // the conversations of the issues that are done
  const talks = new Map();
  for (const p of S.projects ?? []) {
    for (const x of p.sessions) {
      const st = x.status === 'running' ? 'running' : x.status === 'done' ? 'done' : x.status === 'failed' ? 'failed' : 'waiting';
      // the conversation of a Jira issue is that issue's work: its row says it, not a second one beside it
      const of = x.issue && (S.jira?.issues ?? []).find((i) => i.key === x.issue);
      const group = of && jiraGroup(of);
      if (group === 'done') talks.set(x.issue, x);
      if (group === 'work' || (group === 'done' && st !== 'running' && x.status !== 'waiting')) continue;
      if (group === 'done') goOn.add(x.issue);
      rows.push({ kind: 'session', work: x.issue ? 'jira' : 'session', key: x.id, x, p, title: x.title, href: `#/s/${encodeURIComponent(x.id)}`, where: `${p.name}${p.branch ? ` · ${p.branch}` : ''}`, tag: x.tag, tagKind: x.tag?.startsWith('+') ? 'diff' : 'dim', mark: st, group: st === 'running' || x.status === 'waiting' ? 'work' : 'done', right: st === 'running' ? 'working' : x.status === 'waiting' ? 'your turn' : since(x.updatedAt, ago), at: x.updatedAt, on: r.name === 's' && r.arg === x.id });
    }
  }
  for (const i of S.jira?.issues ?? []) {
    const q = queue.find((y) => !y.review && y.key === i.key);
    const group = jiraGroup(i);
    if (group === 'waiting' || (group === 'done' && goOn.has(i.key))) continue;
    const mr = mrNumber(i.mr);
    // (its conversation went on after the work was done: when, and whether that failed)
    const talk = talks.get(i.key)?.updatedAt > (i.at ?? '') ? talks.get(i.key) : undefined;
    const failed = talk?.status === 'failed';
    const at = talk?.updatedAt ?? i.at;
    rows.push({ kind: 'jira', key: i.key, title: `${i.key} ${i.title}`, href: `#/jira/${encodeURIComponent(i.key)}`, where: `${i.project}${i.branch ? ` · ${i.branch}` : ''}`, tag: group === 'done' && mr ? mr : i.key, tagKind: group === 'done' && mr ? 'mr' : 'jira', mark: q && i.state !== 'running' ? 'waiting' : failed ? 'failed' : jiraMark(i.state), group, right: i.state === 'running' ? 'running' : i.state === 'yours' ? 'your turn' : q ? `queued #${q.position}` : i.state === 'paused' ? 'paused' : i.state === 'failed' ? 'failed' : i.state === 'merged' && !failed ? 'merged' : since(at, ago), at: at ?? '', on: r.name === 'jira' && r.arg === i.key });
  }
  // merge requests: being reviewed now, or in the queue; then the local reviews that run
  const { merge = [], local = [], fixes = [] } = S.reviewing ?? {};
  for (const m of merge) rows.push({ kind: 'review', key: m.id, title: `${m.project.split('/').pop()}!${m.iid} ${m.title}`, href: `#/review/${encodeURIComponent(m.id)}`, where: m.project, tag: `!${m.iid}`, tagKind: 'mr', mark: 'running', group: 'work', right: 'reviewing', at: m.startedAt, on: r.name === 'review' && r.arg === m.id });
  // (one whose comments are being fixed: a work with the person until Push has answered them)
  for (const f of fixes) rows.push({ kind: 'review', work: 'fix', key: `fix:${f.id}`, title: `${f.project.split('/').pop()}!${f.iid} ${f.title}`, href: `#/review/${encodeURIComponent(f.id)}`, where: f.project, tag: `!${f.iid}`, tagKind: 'mr', mark: f.status === 'running' ? 'running' : f.status === 'failed' ? 'failed' : 'waiting', group: 'work', right: f.status === 'running' ? 'working' : 'your turn', at: f.startedAt, on: r.name === 'review' && r.arg === f.id });
  for (const q of queue.filter((y) => y.review && !merge.some((m) => m.id === y.review))) rows.push({ kind: 'review', key: q.review, title: q.title ?? q.key, href: `#/review/${encodeURIComponent(q.review)}`, where: q.key, tag: q.key.includes('!') ? `!${q.key.split('!').pop()}` : q.key, tagKind: 'mr', mark: 'waiting', group: 'work', right: `queued #${q.position}`, at: '', on: r.name === 'review' && r.arg === q.review });
  for (const l of local) rows.push({ kind: 'local', key: l.root, title: l.name, href: `#/review/local/${encodeURIComponent(l.root)}`, where: l.scope.kind === 'branch' ? `${l.branch || 'the branch'} → ${l.scope.target}` : `${l.branch ? `${l.branch} · ` : ''}not committed`, mark: 'running', group: 'work', right: 'reviewing', at: l.startedAt, on: r.name === 'review' && r.arg === `local/${l.root}` });
  return rows;
}

/** What is in work, by what it is – in this order, each under its own line (a kind with nothing in work has none). */
const WORK_KINDS = [
  ['jira', 'issues', () => 'Jira issues'],
  ['review', 'review', () => (requestWord() === 'pull request' ? 'Pull request reviews' : 'Merge request reviews')],
  ['fix', 'send', () => (requestWord() === 'pull request' ? 'Pull request comments' : 'Merge request comments')],
  ['local', 'laptop', () => 'Local reviews'],
  ['session', 'folderbig', () => 'Project sessions'],
];
function workByKind(items, open) {
  return WORK_KINDS.map(([kind, ico, name]) => {
    const its = items.filter((x) => (x.work ?? x.kind) === kind);
    return its.length ? h('div', { class: 'wkind', role: 'group', 'aria-label': name(), 'data-work': kind }, foldHead(`home:work/${kind}`, { cls: 'wkhead', name: name(), open }, icon(ico), name(), h('span', { class: 'wcount' }, String(its.length))), open || !SHUT.has(`home:work/${kind}`) ? its.map(workRow) : null) : null;
  });
}

function workRow(x) {
  const link = h('a', { href: x.href, title: x.title },
    h('span', { class: 'wl1' }, h('span', { class: 'wt' }, x.title), h('span', { class: 'wr' }, mark(x.mark, x.title), x.right)),
    h('span', { class: 'wl2' }, h('span', { class: 'ww mono' }, x.where), x.tag ? h('span', { class: `wtag mono t-${x.tagKind}` }, x.tag) : null));
  return h('div', { class: `wk${x.kind === 'session' ? ' sess' : ''}${x.on ? ' on' : ''}`, 'data-kind': x.kind, 'data-row': x.key },
    link,
    x.kind === 'session' ? h('button', { class: 'iconbtn del', title: 'Delete this session', 'aria-label': `Delete session ${x.title}`, onclick: (e) => removeSession(e.currentTarget, x.x) }, icon('trash')) : null);
}

/**
 * A diff's window: its text larger or smaller (A− / A+) and its size, by dragging any of its edges and corners – both
 * kept in settings.json for the next start. The text size is a variable of the page, so every diff window – and the
 * one already open – follows it.
 */
const DIFF_TEXT = { min: 10, max: 24, base: 13 };
function setDiffText(px, save = true) {
  const n = Math.min(DIFF_TEXT.max, Math.max(DIFF_TEXT.min, Math.round(px)));
  document.documentElement.style.setProperty('--dvfs', `${n}px`);
  if (S.info) S.info.diffText = n;
  for (const el of document.querySelectorAll('[data-diff-text]')) el.textContent = `${n}px`;
  for (const el of document.querySelectorAll('[data-diff-zoom]')) el.disabled = el.dataset.diffZoom === '-' ? n <= DIFF_TEXT.min : n >= DIFF_TEXT.max;
  if (save) void call('settings.save', { ui: { diffText: n } }).catch((e) => toast(e.message, true));
  return n;
}
function diffZoom() {
  const now = () => S.info?.diffText ?? DIFF_TEXT.base;
  const btn = (sign, label, title) => h('button', { class: 'btn small dvzoom', type: 'button', 'data-diff-zoom': sign, title, 'aria-label': title, disabled: sign === '-' ? now() <= DIFF_TEXT.min : now() >= DIFF_TEXT.max, onclick: () => setDiffText(now() + (sign === '-' ? -1 : 1)) }, label);
  return h('span', { class: 'dvzoomgrp', role: 'group', 'aria-label': 'Text size' },
    btn('-', 'A−', 'Smaller text'),
    h('button', { class: 'linkbtn mono', type: 'button', 'data-diff-text': '', title: 'The text size – click for the usual one', 'aria-label': 'Usual text size', onclick: () => setDiffText(DIFF_TEXT.base) }, `${now()}px`),
    btn('+', 'A+', 'Larger text'));
}
/**
 * `el` is dragged: `start` is called at the press and gives what a move does (how far the pointer is from the press –
 * also when it has left the window), `end` once the button is let go. A press that moves nothing is no drag.
 */
function dragged(el, start, end) {
  // (what has the focus keeps it, and no text is selected on the way)
  el.addEventListener('mousedown', (e) => e.preventDefault());
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const move = start();
    let moved = false;
    const on = (m) => {
      const [dx, dy] = [m.clientX - e.clientX, m.clientY - e.clientY];
      moved ||= !!(dx || dy);
      if (moved) move(dx, dy);
    };
    el.setPointerCapture(e.pointerId);
    el.classList.add('on');
    el.addEventListener('pointermove', on);
    el.addEventListener('lostpointercapture', () => {
      el.removeEventListener('pointermove', on);
      el.classList.remove('on');
      if (moved) end();
    }, { once: true });
  });
}
/** The diff window takes the size it was last given; each of its edges and corners changes it, a double click on one gives it its usual size again. */
function diffSized(box) {
  // (never larger than the app's window, nor under the system's buttons at the top: .diffview has the limits)
  const size = (b) => {
    box.style.width = b ? `${b.w}px` : '';
    box.style.height = b ? `${b.h}px` : '';
  };
  const keep = (b) => {
    if (S.info) S.info.diffBox = b;
    void call('settings.save', { ui: { diffBox: b ?? null } }).catch((e) => toast(e.message, true));
  };
  size(S.info?.diffBox);
  for (const at of ['n', 'e', 's', 'w', 'ne', 'se', 'sw', 'nw']) {
    // the window stands in the middle: the edge across moves as far the other way, so the size changes twice as much
    const x = at.includes('e') ? 2 : at.includes('w') ? -2 : 0;
    const y = at.includes('s') ? 2 : at.includes('n') ? -2 : 0;
    const edge = h('div', { class: `dvedge ${at}`, 'data-edge': at, title: 'Drag to resize – double-click for the usual size', ondblclick: () => { size(); keep(); } });
    dragged(edge, () => {
      const { width, height } = box.getBoundingClientRect();
      return (dx, dy) => size({ w: Math.max(0, width + x * dx), h: Math.max(0, height + y * dy) });
    }, () => {
      const { width, height } = box.getBoundingClientRect();
      keep({ w: Math.round(width), h: Math.round(height) });
    });
    box.append(edge);
  }
}
/** The border between the list of files and the changes of a diff window: dragged, the list gets wider or narrower (kept in this browser, as its folding is) */
function diffNavGrip(nav) {
  const KEY = 'kurultay.diffNavWidth';
  const width = (px) => { nav.style.flexBasis = px ? `${px}px` : ''; };
  const keep = (px) => { try { window.localStorage.setItem(KEY, px ? String(px) : ''); } catch { /* per viewer only */ } };
  try { width(Number(window.localStorage.getItem(KEY)) || 0); } catch { /* per viewer only */ }
  const grip = h('div', { class: 'dvgrip', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Width of the list of files', title: 'Drag to make the list wider or narrower – double-click for its usual width', ondblclick: () => { width(0); keep(0); } });
  dragged(grip, () => {
    const was = nav.offsetWidth;
    return (dx) => width(Math.max(1, was + dx));
  }, () => keep(nav.offsetWidth));
  return grip;
}

/**
 * The files of a diff window. `later`: those of a very large change that were only named (each `at` its place in the
 * text) – they stand among the others, their lines are read when one comes to them.
 */
function diffFiles(diff, later = []) {
  const files = [];
  let from = 0;
  for (const x of later) {
    files.push(...parseDiff(diff.slice(from, x.at)), { path: x.path, oldPath: x.from ?? x.path, lines: [], later: x });
    from = x.at;
  }
  files.push(...parseDiff(diff.slice(from)));
  for (const f of files) diffCount(f);
  return files;
}
/** how many lines a file of it adds and removes (not known of a new one that was only named) */
function diffCount(f) {
  const n = (kind) => f.lines.reduce((a, l) => a + (l.kind === kind ? 1 : 0), 0);
  [f.add, f.del] = f.later ? [f.later.added, f.later.removed] : [n('add'), n('del')];
}
/** its lines are drawn in blocks of so many, each once it comes near what is seen: a very large change opens at once, too */
const DIFF_ROWS = 200;
/** a line with more characters is cut where it is drawn, and says so */
const DIFF_LINE = 20_000;
/** the room a line takes, in letters of the code's font */
function diffColumns(text) {
  if (!/[^ -~]/.test(text)) return text.length;
  // (its sign stands before it; CJK and the like are twice as wide)
  let n = 1;
  for (const c of text) n += c === '\t' ? 8 - (n % 8) : c >= '\u2e80' ? 2 : 1;
  return n - 1;
}

/**
 * set(), but the children that stay are left where they are: the others go first, then the new ones are put in
 * their places around them – a child that stays is never taken out (it keeps its hover, its focus, its scroll), and one
 * that stands somewhere else now is moved there with them.
 */
function setInPlace(el, ...kids) {
  const list = nodesOf(kids);
  const keep = new Set(list);
  for (const c of [...el.childNodes]) if (!keep.has(c)) c.remove();
  list.forEach((k, i) => { const at = el.childNodes[i]; if (at !== k) el[k.parentNode === el ? 'moveBefore' : 'insertBefore'](k, at ?? null); });
  return el;
}
const nodesOf = (kids) => kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false).map((k) => (k instanceof Node ? k : document.createTextNode(String(k))));

/**
 * The sidebar is drawn again every second while something works, with all its rows and handlers made anew. Put in the
 * place of the old ones they flickered – an element that comes under the pointer has no hover yet, and fades into it –
 * and a click was lost when it fell between the press and the release. So the new ones are drawn over the old: what is the
 * same place or row stays the same element and takes the words, the attributes and the handlers of the new one.
 * (A handler of these parts must find what it changes on the page: the elements it was made with may never get there.)
 */
function drawIn(el, ...kids) {
  const left = [...el.childNodes];
  return setInPlace(el, nodesOf(kids).map((n) => {
    const place = placeOf(n);
    const i = left.findIndex((o) => placeOf(o) === place);
    return i < 0 ? n : drawOver(left.splice(i, 1)[0], n);
  }));
}
/** which one of its kind an element is: a row, a link, a group, a button by its name – else the next one that looks like it */
const placeOf = (n) => (n.nodeType === Node.ELEMENT_NODE
  ? `${n.nodeName} ${n.dataset.row ?? n.dataset.fold ?? n.getAttribute('href') ?? n.getAttribute('aria-label') ?? n.classList[0] ?? ''}`
  : n.nodeName);
function drawOver(old, next) {
  if (old.nodeType !== Node.ELEMENT_NODE) {
    if (old.data !== next.data) old.data = next.data;
    return old;
  }
  // (of a select: read before its options go over to the old one)
  const chosen = next.value;
  if (old.isEqualNode(next)) {
    // nothing changed in it, as in most rows of a long list
    const those = next.querySelectorAll('*');
    old.querySelectorAll('*').forEach((e, i) => takeOver(e, those[i]));
  } else {
    for (const { name } of [...old.attributes]) if (!next.hasAttribute(name)) old.removeAttribute(name);
    for (const { name, value } of next.attributes) if (old.getAttribute(name) !== value) old.setAttribute(name, value);
    drawIn(old, [...next.childNodes]);
  }
  takeOver(old, next, chosen);
  return old;
}
/** what the page does not say of an element: what it does, and what is written or chosen in a field */
function takeOver(old, next, value = next.value) {
  const [was, now] = [DOES.get(old), DOES.get(next)];
  for (const [on, fn] of Object.entries(was ?? {})) old.removeEventListener(on, fn);
  for (const [on, fn] of Object.entries(now ?? {})) old.addEventListener(on, fn);
  if (was || now) DOES.set(old, now);
  if (/^(INPUT|SELECT)$/.test(old.nodeName) && old.value !== value) old.value = value;
}

/**
 * The rail's Models: a line that opens upwards to the models – each with its name, role and usage
 * bar (the speed is in its tooltip). Closed, the line keeps one mark per model, so a model that does
 * not answer is seen at once. Closed by default; the choice is kept in settings.json (ui.modelInfo).
 */
function modelInfo(status) {
  const open = S.info?.modelInfo === true;
  const okOf = (m) => (m.ok === true ? 'yes' : m.ok === false ? 'no' : 'unknown');
  // a status light: lit green when the model answers, red when it does not, unlit when not tested yet (app.css)
  const dot = (m) => h('i', { class: 'mlight', 'data-ok': okOf(m) });
  const rows = !open ? [] : status.models.length
    ? status.models.map((m) => {
        const u = m.usage ?? { active: 0, capacity: 1, pct: 0, by: [] };
        const speed = u.measured ? `${u.tps ?? 0} of ${u.measured} tok/s (the highest measured or seen)` : `${u.active} of ${u.capacity} parallel requests`;
        return h('div', { class: 'model', 'data-usage': m.name, title: `${status.testing ? 'being tested\n' : m.ok === false ? `not answering${m.error ? `: ${m.error}` : ''}\n` : m.ok === undefined ? 'not tested yet\n' : ''}${speed}${u.by.length ? ` · in use by: ${u.by.join(', ')}` : ' · idle'}` },
          h('div', { class: 'mline' }, dot(m), h('span', { class: 'mname', title: m.alias ? m.name : undefined }, `${m.alias || m.name}${roleWord(m.role) ? ` · ${roleWord(m.role)}` : ''}`), m.jira ? h('span', { class: 'jtag', title: 'the Jira work runs on it' }, m.jira) : null),
          h('div', { class: 'ubar', role: 'meter', 'aria-label': `${m.name} usage`, 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(u.pct) }, h('div', { style: `width:${u.pct}%;background:${usageColor(u.pct)}` })));
      })
    : [h('div', { class: 'model none' }, h('i', {}), 'no model set up')];
  const toggle = h('button', { type: 'button', class: 'minfo', 'aria-expanded': String(open), 'aria-controls': 'modelinfo', title: open ? 'Hide the models' : 'Show the models and their usage', onclick: () => act(null, async () => {
    if (S.info) S.info.modelInfo = !open;
    renderSide();
    await call('settings.save', { ui: { modelInfo: !open } });
  }) },
    h('span', { class: 'mlabel' }, 'Models'),
    h('span', { class: 'mdots', 'aria-hidden': 'true' }, status.models.map(dot)),
    h('span', { class: 'grow' }),
    // a small key with the chevron: up opens the list above it, turned down it folds it again
    h('span', { class: 'mfold', 'aria-hidden': 'true' }, icon('fold')));
  return [h('div', { id: 'modelinfo', class: 'minfolist', hidden: !open }, rows), toggle];
}

/**
 * Jira or GitLab at the foot of the rail: its logo only – in its own colours when the last connection test
 * passed, grey when it is not set up or not tested yet, grey with a red dot when the test failed. The logos are
 * the app's own (renderer/brand). A click opens its settings.
 */
function serviceMark(k, name, ok) {
  const what = k === 'jira' ? 'Jira' : k === 'azure' ? 'Azure DevOps' : 'GitLab';
  const state = !name ? 'off' : ok === true ? 'on' : ok === false ? 'bad' : 'untested';
  const said = { off: 'not set up – click to set it up', on: 'connected', bad: 'the last connection test failed – Settings', untested: 'not tested yet – Settings' }[state];
  const label = `${name && name !== what ? name : what} · ${said}`;
  return h('a', { class: `svcmark ${k}`, href: `#/settings/${k === 'jira' ? 'jira' : 'git'}`, 'data-service': k, 'data-state': state, title: label, 'aria-label': label },
    h('img', { src: `brand/${k}.${k === 'azure' ? 'png' : 'svg'}`, alt: '', draggable: 'false' }));
}

/** Home: the work in its groups, the search on top when it is open. */
function homePanel(r) {
  // (all of them: the search narrows what is shown, and shows the others again when its text goes)
  const rows = workRows(r);
  const byAt = (a, b) => (b.at ?? '').localeCompare(a.at ?? '');
  const groups = [
    ['work', 'In work', 'var(--orange)', rows.filter((x) => x.group === 'work').sort((a, b) => (a.mark === 'running' ? 0 : 1) - (b.mark === 'running' ? 0 : 1) || byAt(a, b))],
    ['done', 'Done', 'var(--green)', rows.filter((x) => x.group === 'done').sort(byAt)],
  ];
  const find = SEARCH.open ? h('input', { class: 'sfind', type: 'search', placeholder: 'Search the work – title, project, branch, issue …', 'aria-label': 'Search the work', value: SEARCH.text,
    oninput: (e) => {
      SEARCH.text = e.currentTarget.value;
      set(side.querySelector('.scroll'), fill());
    },
    onkeydown: (e) => {
      if (e.key === 'Escape') closeSearch();
    } }) : null;
  if (find) {
    // only when it was opened: drawn again (work goes on), it leaves the focus where the user is
    if (SEARCH.opened) window.queueMicrotask(() => side.querySelector('.sfind')?.focus());
    SEARCH.opened = false;
  }
  const list = h('div', { class: 'scroll', 'aria-label': 'Work' });
  const fill = () => {
    const ws = SEARCH.text.toLowerCase().split(/\s+/).filter(Boolean);
    const shown = (g) => g.filter((x) => ws.every((w) => `${x.title} ${x.where} ${x.tag ?? ''}`.toLowerCase().includes(w)));
    const out = groups.map(([id, label, color, items]) => {
      const its = shown(items);
      if (!its.length) return null;
      const cut = id === 'done' && !allDone && !ws.length ? 20 : Infinity;
      return h('section', { class: 'wgroup', 'data-group': id, 'aria-label': label },
        foldHead(`home:${id}`, { cls: 'whead', name: label, open: !!ws.length }, h('span', { class: 'ring', style: `border-color:${color}` }), label, h('span', { class: 'wcount' }, String(its.length))),
        !ws.length && SHUT.has(`home:${id}`) ? null : [id === 'work' ? workByKind(its, !!ws.length) : its.slice(0, cut).map(workRow),
        its.length > cut ? h('button', { class: 'fmore wmore', type: 'button', onclick: () => { allDone = true; renderSide(); } }, `${its.length - cut} more`) : null]);
    });
    return out.some(Boolean) ? out : h('div', { class: 'note' }, ws.length ? 'Nothing matches.' : 'No work yet – New session starts one; the folder icon opens a project.');
  };
  set(list, fill());
  return [find ? h('div', { class: 'sfindrow' }, find) : null, list];
}

/** The sidebar folded: a thin strip – open it again, start a session, and whether something works. */
function sideStrip() {
  const working = workRows(route()).filter((x) => x.group === 'work').length;
  return h('div', { class: 'strip' },
    h('button', { class: 'iconbtn ghost on', type: 'button', title: 'Show the sidebar', 'aria-label': 'Show the sidebar', 'aria-expanded': 'false', onclick: () => fold('left') }, icon('panelLeft')),
    h('button', { class: 'iconbtn ghost', type: 'button', title: 'New session', 'aria-label': 'New session', onclick: () => (location.hash = '#/new') }, icon('plus')),
    working ? h('span', { class: 'smark running', role: 'img', 'aria-label': `${working} in work`, title: `${working} in work` }) : null,
    h('span', { class: 'grow' }),
    bugButton(),
    h('a', { class: 'ri', href: '#/settings', title: 'Settings', 'aria-label': 'Settings' }, icon('settings')));
}

/** Report a bug: beside Settings */
const bugButton = () => h('button', { class: 'ri', type: 'button', 'data-bug-report': '', title: 'Report a bug – it goes to the bug page in Confluence', 'aria-label': 'Report a bug', onclick: () => void bugDialog() }, icon('bug'));

/** what was written in the bug window and not sent (closed, or sending failed): there when it opens again */
const bugDraft = { title: '', text: '' };

/**
 * The bug window: a title and a description; Send writes them – with Kurultay's version, the system and the date – as
 * a row of the bug page in Confluence. It stays open with the reason when that fails (nothing written is lost).
 */
async function bugDialog() {
  if (document.querySelector('.modal[data-bug]')) return;
  const where = await call('bugs.where').catch((e) => ({ title: 'Kurultay – Bug reports', error: e.message }));
  const title = h('input', { class: 'inp', 'aria-label': 'Bug title', maxlength: '200', placeholder: 'What goes wrong, in a line', value: bugDraft.title });
  const text = h('textarea', { class: 'inp area', rows: '7', 'aria-label': 'Bug description', placeholder: 'What you did, what happened, what you expected …' });
  text.value = bugDraft.text;
  const err = h('div', { class: 'banner fail', role: 'alert', style: 'display:none;margin:0' });
  const prev = document.activeElement;
  const close = () => {
    back.remove();
    document.removeEventListener('keydown', key, true);
    prev?.focus?.();
  };
  const key = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  };
  const keep = () => {
    bugDraft.title = title.value;
    bugDraft.text = text.value;
    send.disabled = !title.value.trim() || !!where.error;
  };
  const send = h('button', { class: 'btn primary', type: 'button', 'data-bug-send': '', onclick: () => act(send, async () => {
    err.style.display = 'none';
    try {
      const r = await call('bugs.report', { title: title.value, description: text.value });
      bugDraft.title = '';
      bugDraft.text = '';
      // sent: said, with the page to open
      const done = h('button', { class: 'btn primary', type: 'button', onclick: close }, 'Close');
      set(back.querySelector('.askbody'), h('p', { style: 'margin:0', 'data-bug-sent': String(r.n) }, `Bug ${r.n} is on the page "${r.page}". Thank you.`));
      set(back.querySelector('footer'), h('button', { class: 'btn', type: 'button', onclick: () => api.openExternal(r.url) }, 'Open the page'), done);
      done.focus();
    } catch (e) {
      set(err, e.message);
      err.style.display = '';
    }
  }) }, 'Send');
  title.addEventListener('input', keep);
  text.addEventListener('input', keep);
  const cancel = h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel');
  const back = h('div', { class: 'modal-back', onclick: (e) => e.target === back && close() },
    h('div', { class: 'modal ask', 'data-bug': '', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Report a bug' },
      h('header', {}, h('b', {}, 'Report a bug')),
      h('div', { class: 'askbody', style: 'display:flex;flex-direction:column;gap:10px' },
        h('p', { class: 'muted', style: 'margin:0', 'data-bug-where': '' }, where.error ? where.error : `It goes as a row of the page "${where.title}" in Confluence, with Kurultay's version, the system and the date.`),
        title, text, err),
      h('footer', {}, cancel, send)));
  document.body.append(back);
  document.addEventListener('keydown', key, true);
  if (where.error) back.querySelector('[data-bug-where]').style.color = 'var(--red)';
  keep();
  title.focus();
}

function renderSide() {
  const focus = document.activeElement;
  // (a long list has a box to search in, beside the page: that has the focus, not the select)
  const at = side.querySelector('select[aria-expanded="true"]') ?? (side.contains(focus) ? focus : null);
  if (at && (at.tagName === 'SELECT' || at.tagName === 'TEXTAREA' || (at.tagName === 'INPUT' && !/^(checkbox|radio|button)$/.test(at.type)))) {
    // (one that was left unheard – the screen changed while the window was behind another – holds nothing back)
    if (sideWaits !== at) {
      sideWaits = at;
      const left = new window.AbortController();
      for (const end of ['blur', 'shut']) at.addEventListener(end, () => {
        left.abort();
        sideWaits = null;
        // drawn once the focus has moved on (the click that took it may itself redraw), and the click is done
        whenReleased(() => renderSide());
      }, { signal: left.signal });
    }
    return;
  }
  if (side.contains(pressed)) {
    if (!sidePressed) whenReleased(() => { sidePressed = false; renderSide(); });
    sidePressed = true;
    return;
  }
  const r = route();
  const p = place(r);
  side.classList.toggle('folded', !!FOLD.left);
  if (FOLD.left) {
    side.dataset.place = p;
    drawIn(side, sideStrip());
    return;
  }
  const refreshBtn = h('button', { class: `iconbtn${S.refreshing ? ' spin' : ''}`, title: 'Refresh from Jira', 'aria-label': 'Refresh Jira issues', onclick: async () => {
    S.refreshing = true;
    renderSide();
    await act(null, () => loadSide(true));
    S.refreshing = false;
    renderSide();
    S.screen?.refresh?.('jira');
  } }, icon('refresh'));
  const projects = S.projects ?? [];
  const brand = h('div', { class: 'brand' },
    h('a', { class: 'home', href: '#/new', title: `Your work · Kurultay v${S.info?.version ?? ''}`, 'aria-label': 'Kurultay', 'aria-current': p === 'home' ? 'page' : undefined }, h('span', { class: 'mark', html: ICON.logo }), h('b', {}, 'Kurultay')),
    h('span', { class: 'grow' }),
    h('button', { class: `new${r.name === 'new' && !r.arg ? ' on' : ''}`, type: 'button', onclick: () => (location.hash = '#/new') }, icon('plus'), 'New session'),
    h('button', { class: 'iconbtn ghost', type: 'button', title: 'Hide the sidebar', 'aria-label': 'Hide the sidebar', 'aria-expanded': 'true', onclick: () => fold('left') }, icon('panelLeft')));
  const ri = (id, href, name, label) => h('a', { class: `ri${p === id ? ' on' : ''}`, href, title: label, 'aria-label': label, 'aria-current': p === id ? 'page' : undefined }, icon(name));
  const places = h('div', { class: 'places', role: 'navigation', 'aria-label': 'Places' },
    PLACES.map(([id, href, name, label]) => ri(id, href, name, label)),
    h('span', { class: 'grow' }),
    h('button', { class: `iconbtn ghost${SEARCH.open && p === 'home' ? ' on' : ''}`, type: 'button', title: 'Search the work', 'aria-label': 'Search the work', 'data-search': '', 'aria-pressed': String(SEARCH.open && p === 'home'), onclick: () => {
      // (where the person is now: the screen may have moved on since this was drawn)
      const home = place() === 'home';
      SEARCH.open = !(SEARCH.open && home);
      SEARCH.opened = SEARCH.open;
      if (!SEARCH.open) SEARCH.text = '';
      if (!home) location.hash = '#/new';
      else renderSide();
    } }, icon('search')),
    (() => {
      const here = currentProject();
      const label = here ? `Open a command window in ${here}` : 'Open a command window (in your home folder – no project is open)';
      return h('button', { class: 'iconbtn ghost', type: 'button', title: label, 'aria-label': 'Open a command window', 'data-terminal': here ?? '', onclick: (e) => act(e.currentTarget, async () => { const r = await api.openTerminal(currentProject() ?? ''); toast(r.ok ? `A command window opened in ${r.cwd}.` : `No command window: ${r.error}`, !r.ok); }) }, icon('terminal'));
    })());
  let head = null;
  let body;
  if (p === 'home') {
    body = homePanel(r);
  } else if (p === 'projects') {
    const open = r.name === 's' ? undefined : r.arg;
    head = panelHead('Projects', h('button', { class: 'iconbtn', title: 'Open a folder', 'aria-label': 'Open a folder', onclick: (e) => act(e.currentTarget, () => openFolder()) }, icon('plus')));
    // every project with its sessions under it – not only the open one: they are found without opening it first;
    // a new session starts in a project: its +
    body = [h('div', { class: 'scroll' }, projects.length ? projects.map((x) => projectTree(r, x, { link: true, on: x.path === open })) : h('div', { class: 'note' }, 'No project yet – + opens a folder.'))];
  } else if (p === 'jira') {
    head = panelHead('Jira', refreshBtn);
    body = h('div', { class: 'scroll' }, jiraSection(r, null, true).slice(1));
  } else if (p === 'queue') {
    const q = S.queue ?? { items: [] };
    head = panelHead('Queue');
    body = h('div', { class: 'scroll' }, h('div', { class: 'sub' }, `${q.items.length} in the queue${q.paused ? ' · paused' : ''}`), q.items.length ? q.items.map((i) => h('a', { class: 'item', href: i.review ? `#/review/${encodeURIComponent(i.review)}` : `#/jira/${encodeURIComponent(i.key)}` }, h('span', { class: 'qn' }, String(i.position)), h('span', { class: 'txt' }, h('span', { class: 'key' }, i.key), h('span', { class: 't' }, i.title ?? '')), h('span', { class: 'st' }, i.state))) : h('div', { class: 'note' }, 'Nothing in the queue.'));
  } else if (p === 'review') {
    head = panelHead('Review', h('button', { class: `iconbtn${S.refreshing ? ' spin' : ''}`, title: 'Read the merge requests again', 'aria-label': 'Refresh merge requests', onclick: async () => {
      S.refreshing = true;
      renderSide();
      await act(null, () => loadSide(true));
      S.refreshing = false;
      renderSide();
      S.screen?.refresh?.('reviews');
    } }, icon('refresh')));
    body = reviewPanel(r);
  } else if (p === 'ask') {
    const threads = S.asks?.threads ?? [];
    const groups = [];
    for (const t of threads) {
      const d = dayOf(t.at);
      (groups.at(-1)?.[0] === d ? groups.at(-1)[1] : groups[groups.push([d, []]) - 1][1]).push(t);
    }
    head = panelHead('Ask');
    body = [h('button', { class: `new askq${r.name === 'ask' && !r.arg ? ' on' : ''}`, onclick: () => (location.hash = '#/ask') }, icon('pencil'), 'New question'),
      h('div', { class: 'scroll', 'aria-label': 'Questions' }, threads.length ? groups.map(([d, list]) => [h('div', { class: 'day' }, d), list.map((t) => h('a', { class: `q${r.arg === t.id ? ' on' : ''}`, href: `#/ask/${encodeURIComponent(t.id)}`, title: t.title }, t.running ? mark('running', t.title) : null, h('span', {}, t.title)))]) : h('div', { class: 'note' }, 'No question yet.'))];
  } else if (p === 'skills') {
    const all = S.skills?.skills ?? [];
    head = panelHead('Skills', h('button', { class: 'iconbtn', title: 'New skill', 'aria-label': 'New skill', onclick: () => (location.hash = '#/skills/new') }, icon('plus')));
    body = h('div', { class: 'scroll' }, all.length
      ? Object.keys(TAG_NAMES).filter((t) => all.some((k) => k.tag === t)).map((t) => [h('div', { class: 'day' }, TAG_NAMES[t]), all.filter((k) => k.tag === t).map((k) => {
          const id = `${k.target}::${k.name}`;
          return h('a', { class: `q${r.arg === id ? ' on' : ''}`, href: `#/skills/${encodeURIComponent(id)}`, title: `${k.name} · ${k.targetName}` }, h('span', {}, k.name, h('small', {}, ` · ${k.targetName}`)), k.enabled ? null : h('small', { class: 'off' }, 'off'));
        })])
      : h('div', { class: 'note' }, 'No skills yet – + writes one.'));
  } else {
    head = panelHead('Settings');
    body = h('div', { class: 'scroll' }, [['models', 'Models'], ['agents', 'Agents'], ['jira', 'Jira'], ['git', 'Git'], ['editor', 'Editor'], ['general', 'General']].map(([id, label]) => h('a', { class: `q${(r.arg || 'models') === id ? ' on' : ''}`, href: `#/settings/${id}`, 'aria-current': (r.arg || 'models') === id ? 'page' : undefined }, label)));
  }
  const status = S.status ?? { models: [] };
  // the list keeps its place when the same panel is drawn again (choosing an item draws it again)
  const same = side.dataset.place === p;
  const keep = same ? side.querySelector('.scroll')?.scrollTop : 0;
  side.dataset.place = p;
  drawIn(side,
    brand,
    places,
    head,
    body,
    h('div', { class: 'status' },
      // only while a test runs; when it ends the marks say the rest
      status.testing ? h('div', { class: 'testing', role: 'status', 'data-testing': status.testing }, mark('running', 'testing'), status.testing === 'full' ? 'Measuring the models …' : 'Testing the models …') : null,
      // Models: the models with their usage bars, opening upwards; closed by default (Settings keeps the choice)
      ...modelInfo(status),
      // Settings, then Jira and GitLab each with their own mark: a failing GitLab test does not paint Jira red
      h('div', { class: 'foot' },
        h('a', { class: `ri${p === 'settings' ? ' on' : ''}`, href: '#/settings', title: 'Settings', 'aria-label': 'Settings', 'aria-current': p === 'settings' ? 'page' : undefined }, icon('settings')),
        bugButton(),
        h('span', { class: 'grow' }),
        ...[['jira', status.jira, status.jiraOk], [status.gitKind === 'azure' ? 'azure' : 'gitlab', status.git, status.gitOk]].map(([k, name, ok]) => serviceMark(k, name, ok))),
    ),
  );
  const list = side.querySelector('.scroll');
  if (list && keep !== undefined) list.scrollTop = keep;
  // another place's list: what is open is in sight (once its list is read)
  if (!same) sideFind = true;
  const chosen = sideFind && side.querySelector('.scroll :is(.item, .sess, .wk, .q).on');
  if (chosen) {
    sideFind = false;
    chosen.scrollIntoView({ block: 'nearest' });
  }
}

// ---------- folding bars ----------

const FOLD = (() => {
  try {
    return JSON.parse(window.localStorage.getItem('kurultay.folded') ?? '{}') ?? {};
  } catch {
    return {};
  }
})();

/**
 * A SKILL.md renamed: the name in its frontmatter and its title (`# <name>`, the first line after it) – each only when
 * it was the old name (or the new skill's): what the person wrote stays.
 */
function skillRenamed(body, from, to) {
  const fm = /^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(body);
  const end = fm ? fm[0].length : 0;
  const was = (x) => x === from || x === 'new-skill';
  const head = fm ? fm[0].replace(/^(name:[ \t]*)([^\r\n]*?)([ \t]*)$/m, (all, a, n, z) => (was(n) ? `${a}${to}${z}` : all)) : '';
  const rest = body.slice(end).replace(/^(\s*)#[ \t]+([^\r\n]+?)[ \t]*(?=\r?\n|$)/, (all, a, n) => (was(n) ? `${a}# ${to}` : all));
  return head + rest;
}

/** Fold a bar (the sidebar, or the details on the right of a screen) or open it again – remembered. */
function fold(which) {
  FOLD[which] = !FOLD[which];
  try {
    window.localStorage.setItem('kurultay.folded', JSON.stringify(FOLD));
  } catch {
    /* not kept – folds for this window only */
  }
  if (which === 'left') renderSide();
  else paintRight();
}

/** The right bars of the screen and their buttons, as FOLD says. */
function paintRight() {
  const folded = !!FOLD.right;
  for (const bar of document.querySelectorAll('.rbar')) bar.classList.toggle('folded', folded);
  for (const b of document.querySelectorAll('button.rtoggle')) {
    b.title = `${folded ? 'Show' : 'Hide'} the details`;
    b.setAttribute('aria-label', b.title);
    b.setAttribute('aria-expanded', String(!folded));
    b.classList.toggle('on', !folded);
  }
}

/** The button that folds the right bar of a screen, or opens it again. */
function rightToggle() {
  const b = h('button', { class: 'iconbtn ghost rtoggle', type: 'button', onclick: () => fold('right') }, icon('panelRight'));
  window.queueMicrotask(paintRight);
  return b;
}

/** The first row of a right bar: its tabs (or its name), with the button that folds the bar at its end. */
function barTop(first) {
  return h('div', { class: 'bartop' }, first, rightToggle());
}

/**
 * The right bar of a screen (details of a session, an issue or a review); folded, a thin strip from top to bottom with
 * a chevron in its middle – all of it is the button that opens the bar again (lit as a whole under the pointer).
 */
function rightBar(aside) {
  const rail = h('button', { class: 'rrail rtoggle', type: 'button', onclick: () => fold('right') }, icon('left'));
  window.queueMicrotask(paintRight);
  return h('div', { class: `rbar${FOLD.right ? ' folded' : ''}` }, aside, rail);
}

async function removeSession(btn, x) {
  if (!(await ask('Delete the session?', h('div', {}, h('b', {}, x.title), h('p', {}, 'The session, its log and the work it kept are deleted from the disk. The changes it made in the project stay – and can no longer be discarded.'), x.tree ? h('p', {}, 'Its work tree goes too, unless it has work that is not on the server.') : null), { ok: 'Delete', danger: true }))) return;
  await act(btn, async () => {
    const r = await call('sessions.remove', { id: x.id });
    if (r.kept) toast(`The work tree is kept – it has work that is not on the server: ${r.kept}`);
    if (route().name === 's' && route().arg === x.id) location.hash = '#/new';
    await loadSide();
  });
}

async function removeProject(btn, p) {
  const ours = p.managed;
  // a Jira issue worked on in the folder itself (In project): its conversation is the issue's – it stays, and so does
  // what Kurultay keeps about the folder (the records of its turns); Clean on the issue removes them
  const issues = ours ? [] : p.sessions.filter((x) => x.issue).map((x) => x.issue);
  const gone = p.sessions.length - issues.length;
  const body = h('div', {}, h('b', {}, p.name), h('div', { class: 'muted', style: 'font-size:12px;word-break:break-all' }, p.path),
    issues.length
      ? h('p', {}, `${gone ? `Deleted from the disk: its ${gone === 1 ? 'session' : `${gone} sessions`}. ` : ''}It leaves your projects; the work of ${issues.join(', ')} (In project) and what Kurultay keeps about the folder stay – Clean on the issue removes them.`)
      : h('p', {}, `Deleted from the disk: ${gone ? `its ${gone === 1 ? 'session' : `${gone} sessions`} and ` : ''}${ours ? 'this folder – Kurultay made it' : 'what Kurultay keeps about it (index, analysis, runs, the project\'s skills – in Kurultay\'s own folder, not in the project)'}.`),
    ours ? null : h('p', {}, 'The project folder itself is not touched.'));
  if (!(await ask('Delete the project?', body, { ok: 'Delete', danger: true }))) return;
  await act(btn, async () => {
    // the project open in the middle – a session of it, its page, or picked for a new session – before it goes
    const open = currentProject() === p.path;
    const r = await call('projects.remove', { path: p.path });
    if (r.failed?.length) toast(`Could not delete everything: ${r.failed.join(', ')}`, true);
    await loadSide();
    if (open) {
      // a new session with no project of the deleted one: drawn again also when the address is #/new already
      if (location.hash === '#/new') show();
      else location.hash = '#/new';
    } else S.screen?.refresh?.('projects');
  });
}

/** The project open now: the one of the session shown, of the project page, or the one picked for a new session. */
function currentProject() {
  const r = route();
  const projects = S.projects ?? [];
  if (r.name === 's') return projects.find((x) => x.sessions.some((y) => y.id === r.arg))?.path;
  if ((r.name === 'new' || r.name === 'projects') && r.arg) return r.arg;
  return S.screen?.project?.() || undefined;
}

/** Open a project folder and show its chat (the agent finds its way in the project itself). */
async function openFolder() {
  const path = await api.pickFolder();
  if (!path) return undefined;
  await call('projects.add', { path });
  await loadSide();
  location.hash = `#/new/${encodeURIComponent(path)}`;
  return path;
}

// ---------- work log ----------

/** the two lines above the first @@ of a diff name its file; any other one that begins with --- or +++ is a line of code (`-- a comment` that was taken out) */
const namesFile = (logs, i) => (logs[i].startsWith('---') ? !!logs[i + 1]?.startsWith('+++') && !!logs[i + 2]?.startsWith('@@') : logs[i].startsWith('+++') && !!logs[i - 1]?.startsWith('---') && !!logs[i + 1]?.startsWith('@@'));
const changesOf = (logs) => logs.filter((_, i) => !namesFile(logs, i));
function lineClass(l) {
  if (l.startsWith('+')) return 'ln add';
  if (l.startsWith('-')) return 'ln del';
  if (l.startsWith('$ ')) return 'ln cmd';
  if (l.startsWith('! ')) return 'ln warn';
  if (l.startsWith('@@')) return 'ln hunk';
  return 'ln';
}
/**
 * The lines of a step. An edit's diff (a step with @@ lines) is coloured in the language of the file
 * the step names; a link opens in the browser (the click handler of the page).
 */
function logLines(l) {
  const file = /[\w./\\-]+\.[A-Za-z0-9]+\b/.exec(l.what ?? '')?.[0];
  const diff = l.logs.some((g) => g.startsWith('@@'));
  const lang = file && diff ? langOfPath(file) : '';
  return l.logs.map((g, i) => {
    const head = diff ? namesFile(l.logs, i) : /^(\+\+\+|---)/.test(g);
    const cls = head ? 'ln' : lineClass(g);
    if (lang && !head && /^[+\- ]/.test(g)) return h('div', { class: `${cls} code` }, h('span', { class: 'dm' }, g.slice(0, 1)), tokensEl(highlight(g.slice(1), lang)));
    return h('div', { class: cls }, /^https?:\/\/\S+$/.test(g) ? h('a', { href: g }, g) : g);
  });
}
const TAG = { pend: 'NEXT', ok: 'DONE', fail: 'FAILED' };
/** what the agent is told about a note of the person's (jira-worker.ts goalText) – the person sees it as their note */
const NOTE_FOR_AGENT = 'Note added by the user in Kurultay – a clarification or an extra goal; follow it on top of the issue:\n';
const asWritten = (text) => text.split(NOTE_FOR_AGENT).join('**Your note:** ');
const MARK = { done: '✓', running: '●', failed: '✕', waiting: '‖', warn: '!', next: '○' };
const WORD = { done: 'done', running: 'running', failed: 'failed', waiting: 'waiting', warn: 'not run', next: 'not started' };
const STAGE_COLOR = { prepare: 'var(--text)', project: 'var(--text)', agent: 'var(--text)', verify: 'var(--text)', apply: 'var(--text)', deliver: 'var(--text)' };

/** The todo list of the agent at work; its name (T1, T1r-1…) says which agent's list it is. */
function todoSection(todos, owner) {
  const cls = (t) => ({ completed: 'done', in_progress: 'doing', dropped: 'dropped' })[t.status] ?? '';
  return h('section', { 'data-todos': owner ?? '' },
    h('h2', { class: 'cap' }, 'TODO', todos.length ? h('span', { class: 'tcount' }, ` · ${todos.filter((t) => t.status === 'completed').length}/${todos.length}`) : null, owner ? h('span', { class: 'owner', title: 'the agent this list belongs to (T1 = task 1, r = retry on another model, c = more candidates, -1 = candidate 1)' }, ` · ${owner}`) : null),
    todos.length ? todos.map((t) => h('div', { class: `todo ${cls(t)}` }, h('i'), h('span', {}, t.content))) : h('span', { class: 'dim' }, 'The agent writes its list here.'));
}

/** A question in the app's own look (light/dark theme); resolves true for the main button. Esc or the backdrop: false. */
/** A question with OK and Cancel (true / false); `more`: other answers ({label, value}) shown before OK, each resolving to its value. */
/**
 * A question in a window of its own: OK (or `ok`), Cancel, and `more` buttons. `small`: a short question – a narrow
 * window, Cancel focused (Enter does not do a dangerous thing by mistake). `go`: what OK does (it gets its button) –
 * the window closes when that says true.
 */
function ask(title, body, { ok = 'OK', danger = false, focus, cancel = 'Cancel', more = [], small = false, go } = {}) {
  return new Promise((resolve) => {
    const prev = document.activeElement;
    const done = (v) => {
      back.remove();
      document.removeEventListener('keydown', key, true);
      prev?.focus?.();
      resolve(v);
      // (after what the answer starts: a file that goes with it is not let go)
      setTimeout(leftBoxes);
    };
    const key = (e) => {
      // (a menu or a file open over the window takes Esc first)
      if (e.key === 'Escape' && !document.querySelector('.popmenu, .fileview')) { e.preventDefault(); done(false); }
    };
    const yes = h('button', { class: `btn ${danger ? 'danger' : 'primary'}`, onclick: async () => { if (!go || ((await go(yes)) && back.isConnected)) done(true); } }, ok);
    const no = h('button', { class: 'btn', onclick: () => done(false) }, cancel);
    const back = h('div', { class: 'modal-back', onclick: (e) => e.target === back && done(false) },
      h('div', { class: `modal ask${small ? ' small' : ''}`, role: 'alertdialog', 'aria-modal': 'true', 'aria-label': title },
        h('header', {}, h('b', {}, title)),
        h('div', { class: 'askbody' }, body),
        h('footer', {}, no, more.map((m) => h('button', { class: 'btn', onclick: () => done(m.value) }, m.label)), yes)));
    document.body.append(back);
    document.addEventListener('keydown', key, true);
    (focus ?? (small ? no : yes)).focus();
  });
}

/**
 * A small menu under a button; Esc, a click outside or a choice closes it. An item is [text, fn, cls, { icon, hint }] –
 * or a group, { text, count, icon, items }, that opens its own menu at its right (pointer, click, →; ← or Esc closes it
 * again), and so may a group in that one.
 */
let closeMenu;
function popMenu(btn, label, items) {
  closeMenu?.();
  for (const x of document.querySelectorAll('.popmenu')) x.remove();
  // the open menus, each with the row it came from (the first: the button)
  const menus = [];
  const cut = (n) => {
    while (menus.length > n) {
      const { el, from } = menus.pop();
      el.remove();
      if (!menus.length) continue;
      from.classList.remove('open');
      from.setAttribute('aria-expanded', 'false');
    }
  };
  const close = () => {
    cut(0);
    closeMenu = undefined;
    document.removeEventListener('mousedown', outside, true);
    document.removeEventListener('keydown', esc, true);
  };
  const outside = (e) => !menus.some((m) => m.el.contains(e.target)) && !btn.contains(e.target) && close();
  /** the last menu closes: its row has the focus again */
  const back = () => {
    const { from } = menus.at(-1);
    if (menus.length > 1) cut(menus.length - 1);
    else close();
    from.focus();
  };
  const esc = (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    back();
  };
  const leaf = ([text, fn, cls, more]) => {
    const row = h('button', { class: `mi${more?.icon ? ' grp' : ''}${cls ? ` ${cls}` : ''}`, type: 'button', role: 'menuitem', onclick: () => { close(); void fn(); } });
    if (more?.icon) row.append(icon(more.icon, 'gicon'), h('span', { class: 'gname' }, text), more.hint ? h('span', { class: 'gcount' }, more.hint) : '');
    else row.textContent = text;
    return row;
  };
  const group = (g, depth) => {
    const row = h('button', { class: 'mi grp', type: 'button', role: 'menuitem', 'aria-haspopup': 'menu', 'aria-expanded': 'false' },
      g.icon ? icon(g.icon, 'gicon') : null, h('span', { class: 'gname' }, g.text), h('span', { class: 'gcount' }, String(g.count ?? (g.icon ? '' : g.items.length))), h('span', { class: 'gchev', html: ICON.right }));
    const show = (focus) => {
      if (menus[depth + 1]?.from !== row) {
        cut(depth + 1);
        open(g.text, g.items, row);
      }
      if (focus) menus[depth + 1].el.querySelector('button')?.focus();
    };
    row.addEventListener('mouseenter', () => show(false));
    row.addEventListener('click', () => show(true));
    row.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      show(true);
    });
    return row;
  };
  function open(name, list, from) {
    const depth = menus.length;
    const el = h('div', { class: `popmenu${depth ? ' sub' : ''}`, role: 'menu', 'aria-label': name },
      list.length ? list.map((x) => (Array.isArray(x) ? leaf(x) : group(x, depth))) : h('div', { class: 'mi none' }, 'Nothing here'));
    el.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft' && depth) {
        e.preventDefault();
        cut(depth + 1);
        return back();
      }
      // ↑ ↓ go through the items of a menu
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const all = [...el.querySelectorAll(':scope > button')];
      const i = all.indexOf(document.activeElement);
      all[(i + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus();
      e.preventDefault();
    });
    // the pointer on a plain item: what is open beside this menu closes
    el.addEventListener('mouseover', (e) => {
      const b = e.target.closest?.('button.mi');
      if (b && !b.hasAttribute('aria-haspopup')) cut(depth + 1);
    });
    document.body.append(el);
    menus.push({ el, from });
    const at = from.getBoundingClientRect();
    const w = el.offsetWidth;
    const hgt = el.offsetHeight;
    if (!depth) {
      el.style.left = `${Math.max(8, Math.min(at.left, window.innerWidth - w - 8))}px`;
      el.style.top = `${Math.max(8, at.bottom + 6 + hgt > window.innerHeight ? at.top - hgt - 6 : at.bottom + 6)}px`;
      return;
    }
    from.classList.add('open');
    from.setAttribute('aria-expanded', 'true');
    // at the right of its row, its first item level with it; at the left when there is no room – and over the menus
    // when there is none on either side (a narrow window)
    const box = menus[depth - 1].el.getBoundingClientRect();
    const first = menus[0].el.getBoundingClientRect();
    const right = box.right + 4 + w <= window.innerWidth - 8;
    const left = Math.min(box.left, first.left) - w - 4;
    el.style.left = `${right ? box.right + 4 : left >= 8 ? left : Math.max(8, window.innerWidth - w - 8)}px`;
    el.style.top = `${Math.max(8, Math.min(right || left >= 8 ? at.top - 5 : at.bottom + 2, window.innerHeight - hgt - 8))}px`;
  }
  open(label, items, btn);
  closeMenu = close;
  document.addEventListener('mousedown', outside, true);
  document.addEventListener('keydown', esc, true);
  menus[0].el.querySelector('button')?.focus();
}

/**
 * The skills of a box's menu: one put in its text as $name, where the caret is. In groups by the step they are for –
 * only the groups that have skills – when they are of more than one step; else the skills themselves.
 */
function skillItems(input, all) {
  const put = (k) => [`$${k.name}${k.target === 'global' ? '' : ` · ${k.targetName}`}`, () => {
    const at = input.selectionStart ?? input.value.length;
    const before = input.value.slice(0, at);
    const add = `${before && !/\s$/.test(before) ? ' ' : ''}$${k.name} `;
    input.value = `${before}${add}${input.value.slice(at)}`;
    input.focus();
    input.selectionStart = input.selectionEnd = at + add.length;
  }];
  const byTag = Object.keys(TAG_NAMES).map((t) => [t, all.filter((k) => (TAG_NAMES[k.tag] ? k.tag : 'general') === t)]).filter(([, ks]) => ks.length);
  return byTag.length > 1 ? byTag.map(([t, ks]) => ({ text: TAG_NAMES[t], items: ks.map(put) })) : all.map(put);
}

/**
 * `$` at the start of a word opens the skills of a box as a list, over it or under it: what is typed after the `$` filters
 * them, ↑ ↓ and Enter or Tab (or a click) put one in the text as $name, Esc closes the list and leaves the text. The box
 * keeps the focus; a word no skill has in its name (`$5`) shows no list and keeps its keys. Enter takes the marked one:
 * after other words none is until a name is begun or ↑ ↓ mark it – "100 $" and "echo $R" are sent as they are.
 */
function skillList(input, skills) {
  /** the list: { from: where its $ is, all: the skills (none yet: they are being read), pop, up, q, items: [{ el, k }], at: the marked one } */
  let cur;
  /** where the $ is whose list was closed with Esc: it stays closed while its word is written on */
  let closed = -1;
  const word = () => {
    const at = input.selectionStart;
    const m = at === input.selectionEnd && /(?:^|[\s(`])\$([\w-]*)$/.exec(input.value.slice(0, at));
    return m ? { from: at - m[1].length - 1, q: m[1] } : undefined;
  };
  const hide = () => {
    cur.pop?.remove();
    cur.pop = cur.at = undefined;
    cur.items = [];
    input.removeAttribute('aria-controls');
    input.removeAttribute('aria-activedescendant');
  };
  const close = () => {
    if (!cur) return;
    hide();
    cur = undefined;
    window.removeEventListener('keydown', key, true);
    window.removeEventListener('scroll', place, true);
    for (const ev of ['resize', 'hashchange']) window.removeEventListener(ev, close);
  };
  function place() {
    if (!cur?.pop) return;
    const r = input.getBoundingClientRect();
    const [tall, wide] = [cur.pop.offsetHeight, cur.pop.offsetWidth];
    cur.up ??= r.top - 8 >= tall + 6;
    cur.pop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - wide - 8))}px`;
    cur.pop.style.top = `${Math.max(8, cur.up ? r.top - tall - 6 : Math.min(r.bottom + 6, window.innerHeight - tall - 8))}px`;
  }
  const mark = (x) => {
    for (const y of cur.items) {
      y.el.classList.toggle('act', y === x);
      y.el.setAttribute('aria-selected', String(y === x));
    }
    cur.at = x;
    input.setAttribute('aria-activedescendant', x.el.id);
    x.el.scrollIntoView({ block: 'nearest' });
  };
  const put = ({ k }) => {
    const { from } = cur;
    close();
    const end = from + 1 + /^[\w-]*/.exec(input.value.slice(from + 1))[0].length;
    input.setRangeText(`$${k.name}${/^[ \t]/.test(input.value.slice(end)) ? '' : ' '}`, from, end);
    input.focus();
    input.selectionStart = input.selectionEnd = from + k.name.length + 2;
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  };
  const whole = (k) => k.name.toLowerCase() === cur.q.toLowerCase();
  /** the message is only the word begun here */
  const alone = () => /^\$[\w-]*$/.test(input.value.trim());
  function paint(q) {
    hide();
    cur.q = q;
    const at = (k) => k.name.toLowerCase().indexOf(q.toLowerCase());
    // the one whose whole name is there, those that begin with it, those that have it
    const rank = (k) => (whole(k) ? 0 : at(k) ? 2 : 1);
    const hits = cur.all.filter((k) => at(k) >= 0).sort((a, b) => rank(a) - rank(b));
    if (!hits.length && (cur.all.length || q)) return;
    cur.items = hits.map((k, i) => {
      const el = h('div', { class: 'selopt', role: 'option', id: `skill-option-${i}`, 'aria-selected': 'false', title: k.description || undefined },
        h('span', { class: 'sv' }, `$${k.name}${k.target === 'global' ? '' : ` · ${k.targetName}`}`), h('span', { class: 'sd' }, k.description));
      const x = { el, k };
      el.addEventListener('mousemove', () => cur?.at !== x && mark(x));
      el.addEventListener('click', () => put(x));
      return x;
    });
    cur.pop = h('div', { class: 'selpop', id: 'skill-list', role: 'listbox', 'aria-label': 'Skills' },
      hits.length ? h('div', { class: 'selitems' }, cur.items.map((x) => x.el)) : h('div', { class: 'selnone' }, 'No skill here yet – add one on the Skills screen.'));
    // (a click in it leaves the focus in the box)
    cur.pop.addEventListener('mousedown', (e) => e.preventDefault());
    document.body.append(cur.pop);
    input.setAttribute('aria-controls', 'skill-list');
    if (hits.length && (alone() || (q && hits[0].name.startsWith(q)))) mark(cur.items[0]);
    place();
  }
  function key(e) {
    if (document.activeElement !== input) return close();
    // (a key that finishes a word of an input method is its own)
    if (e.isComposing) return;
    const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
    // nothing to pick yet, or at all: Enter does not send a message that is only the word begun here
    const wait = () => { if (e.key === 'Enter' && alone()) stop(); };
    if (!cur.all) return wait();
    if (!cur.pop) return;
    if (e.key === 'Escape') {
      stop();
      closed = cur.from;
      close();
    } else if (!cur.items.length) wait();
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      stop();
      const i = cur.items.indexOf(cur.at) + (e.key === 'ArrowDown' ? 1 : -1);
      mark(cur.items[Math.max(0, Math.min(cur.items.length - 1, i))]);
    } else if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
      // (none is chosen, or its name is there already: Enter is the box's)
      if (e.key === 'Enter' && (!cur.at || whole(cur.at.k))) return close();
      stop();
      put(cur.at ?? cur.items[0]);
    }
  }
  /** `typed`: only what is typed opens it – a caret that goes to a `$` does not */
  function look(typed) {
    const w = word();
    if (w?.from !== closed) closed = -1;
    if (cur && cur.from !== w?.from) close();
    if (!w || w.from === closed) return;
    if (cur) return void (cur.all && cur.q !== w.q && paint(w.q));
    if (!typed) return;
    const mine = cur = { from: w.from, items: [] };
    window.addEventListener('keydown', key, true);
    window.addEventListener('scroll', place, true);
    for (const ev of ['resize', 'hashchange']) window.addEventListener(ev, close);
    skills().catch(() => []).then((all) => {
      if (cur !== mine) return;
      mine.all = all;
      const now = word();
      if (now?.from === mine.from) paint(now.q);
      else close();
    });
  }
  input.addEventListener('input', () => look(true));
  for (const ev of ['keyup', 'click']) input.addEventListener(ev, () => cur && look());
  input.addEventListener('blur', close);
}

/** The skills of an issue's work: its project's and every project's (`source`: the place Run's window shows now). */
const issueSkills = async (key, source) => (await call('skills.issue', { key, ...(source ? { source } : {}) })).skills;

// ---------- files with a message, a note or a question (they are marks in its text: files.js) ----------

/** what is attached, by id: { name, kind, about, thumb, … } – read once (a file does not change) */
const FILES = new Map();
function fileInfo(id) {
  if (!FILES.has(id)) {
    FILES.set(id, call('files.get', { id, picture: true }).then(async ({ url, ...f }) => ({ ...f, ...(url ? { thumb: await smallPicture(url).catch(() => undefined) } : {}) })));
    FILES.get(id).then((f) => f.gone && FILES.delete(id), () => FILES.delete(id));
  }
  return FILES.get(id);
}
const sizeText = (n) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** One file, as it is shown in a box and in a message: a picture small, anything else by its name; a click shows it. */
function fileChip(f, more) {
  if (!f) return h('span', { class: 'fchip', role: 'listitem', 'aria-busy': 'true' }, icon('file', 'ficon'), more);
  const say = [f.name, f.gone ? 'it is not there any more' : [f.about, sizeText(f.bytes)].join(', '), f.missing].filter(Boolean).join('\n');
  const body = f.thumb ? h('img', { src: f.thumb, alt: f.name }) : [icon(f.kind === 'image' ? 'file' : 'fileText', 'ficon'), h('span', { class: 'fname' }, h('b', {}, f.name), h('small', {}, f.gone ? 'deleted' : f.about))];
  return h('span', { class: `fchip${f.thumb ? ' pic' : ''}${f.gone ? ' gone' : ''}`, role: 'listitem', 'data-file': f.id, title: say },
    f.gone ? h('span', { class: 'fopen' }, body) : h('button', { class: 'fopen', type: 'button', 'aria-label': `Show ${f.name}`, onclick: () => void showFile(f) }, body), more);
}

/** The files of a text that was sent: null when it has none. */
function filesRow(text) {
  const list = filesIn(text);
  if (!list.length) return null;
  return h('span', { class: 'files sent', role: 'list', 'aria-label': 'Files' }, list.map(({ id, name }) => {
    const wait = fileChip(undefined, h('span', { class: 'fname' }, h('b', {}, name)));
    fileInfo(id).then((f) => wait.replaceWith(fileChip({ ...f, name: f.name ?? name })), () => undefined);
    return wait;
  }));
}

/** the file one looks at, or waits for */
let looking;
const showFile = (f) => viewFile(f, () => call('files.get', { id: f.id, picture: true, text: true }));
/** A picture large, or the text of a document as the model reads it: one at a time (`read` may take long: it can be closed meanwhile). */
async function viewFile({ id, name }, read) {
  // (a double click is one look)
  if (looking?.id === id) return;
  looking?.close();
  const prev = document.activeElement;
  const close = () => {
    if (looking === me) looking = undefined;
    clearTimeout(slow);
    back.remove();
    document.removeEventListener('keydown', key, true);
    if (back.dataset.shown) prev?.focus?.();
  };
  const me = (looking = { id, close });
  const key = (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  const shut = h('button', { class: 'btn small', onclick: close }, 'Close');
  const about = h('span', { class: 'muted' });
  const inside = h('div', { class: 'modal fileview', role: 'dialog', 'aria-modal': 'true', 'aria-label': name }, h('header', {}, h('b', { class: 'ell', title: name }, name), about, h('span', { class: 'grow' }), shut));
  // (the second click of a double click on the file falls on the backdrop: it is no click beside the view)
  const back = h('div', { class: 'modal-back', onclick: (e) => e.target === back && e.detail < 2 && close() }, inside);
  const show = (...parts) => {
    // (its head stays where it is: Close has the focus)
    while (inside.children.length > 1) inside.lastChild.remove();
    inside.append(...parts.filter(Boolean));
    if (back.dataset.shown) return;
    back.dataset.shown = 'yes';
    document.body.append(back);
    document.addEventListener('keydown', key, true);
    shut.focus();
  };
  const slow = setTimeout(() => show(h('div', { class: 'freading muted', role: 'status' }, READING)), 200);
  const f = await read().catch((e) => ({ gone: true, why: e.message }));
  // (closed, or another file clicked on: nobody waits for it any more)
  if (looking !== me) return;
  clearTimeout(slow);
  // (neither a picture nor a text: another program holds it now)
  if (f.gone || (!f.url && f.text === undefined)) {
    close();
    return toast(f.why ?? (f.gone ? 'The file is not there any more.' : 'The file could not be read now – try it again.'), true);
  }
  about.textContent = [f.width ? `${f.width} × ${f.height}` : f.about, sizeText(f.bytes)].join(' · ');
  inside.classList.toggle('pic', !!f.url);
  show(f.missing && h('div', { class: 'fmissing' }, `The model reads this text – ${f.missing}.`),
    f.url ? h('div', { class: 'fbig' }, h('img', { src: f.url, alt: name })) : h('pre', { class: 'mono', tabindex: '0' }, f.text, f.chars > f.text.length ? h('span', { class: 'muted' }, `\n… ${(f.chars - f.text.length).toLocaleString('en-US')} characters more`) : null));
}

/** A file attached to an issue in Jira: as the agent got it, or from Jira. A picture comes as it is and is opened here. */
async function issueFile(key, id) {
  const { data, ...f } = await call('jira.file', { key, id });
  if (!data) return f;
  const picture = await wholePicture(data, f.name);
  if (picture) return { ...f, ...picture };
  // (a drawing that cannot be drawn is still a text)
  if (pictureType(data, f.name)?.type === 'svg') return call('jira.file', { key, id, text: true });
  throw new Error(`${f.name}: ${DAMAGED}`);
}
/** the small pictures of the files attached to issues, by Jira's id: each fetched once, two at a time */
const PREVIEWS = new Map();
/** a picture larger than this is fetched when one opens it */
const PREVIEW_BYTES = 10 * 1024 * 1024;
let fetching = 0;
const waitingPreviews = [];
function issuePreview(key, f, still) {
  if (!PREVIEWS.has(f.id)) {
    const p = (async () => {
      if (fetching >= 2) await new Promise((go) => waitingPreviews.push(go));
      fetching++;
      try {
        // (its screen was left meanwhile: asked for again when it is opened)
        if (!still()) throw new Error(LEFT);
        const { data, url } = await call('jira.file', { key, id: f.id });
        return data ? await previewOf(data, f.name) : url && (await smallPicture(url));
      } finally {
        fetching--;
        waitingPreviews.shift()?.();
      }
    })();
    PREVIEWS.set(f.id, p);
    p.catch(() => PREVIEWS.get(f.id) === p && PREVIEWS.delete(f.id));
  }
  // (it was left as another screen asked for it, and one is back)
  return PREVIEWS.get(f.id).catch((e) => {
    if (e.message !== LEFT || !still()) throw e;
    return issuePreview(key, f, still);
  });
}
const LEFT = 'left';
const READING = 'Reading …';
/** What is attached to an issue in Jira, under its description: pictures small, anything else by its name; a click shows it. */
function issueFiles(key, list, still) {
  const chip = (f, small, thumb) => {
    const about = [sizeText(f.size), f.by, f.at ? relTime(f.at) : ''].filter(Boolean).join(' · ');
    const body = thumb ? h('img', { src: thumb, alt: f.name }) : [icon(small ? 'file' : 'fileText', 'ficon'), h('span', { class: 'fname' }, h('b', {}, f.name), h('small', {}, small ?? sizeText(f.size)))];
    return h('span', { class: `fchip${thumb ? ' pic' : small && small !== READING ? ' says' : ''}`, role: 'listitem', 'data-issue-file': f.id, title: [f.name, about, f.why ? `The agent does not get it: ${f.why}` : ''].filter(Boolean).join('\n') },
      f.why ? h('span', { class: 'fopen' }, body) : h('button', { class: 'fopen', type: 'button', 'aria-label': `Show ${f.name}`, onclick: () => void viewFile(f, () => issueFile(key, f.id)) }, body));
  };
  const pics = list.filter((f) => f.picture && f.size <= PREVIEW_BYTES);
  const others = list.filter((f) => !pics.includes(f));
  return [
    pics.length ? h('div', { class: 'files', role: 'list', 'aria-label': 'Pictures' }, pics.map((f) => {
      const wait = chip(f, READING);
      issuePreview(key, f, still).then((thumb) => wait.replaceWith(chip(f, undefined, thumb)), (e) => e.message !== LEFT && wait.replaceWith(chip(f, e.message.replace(`${f.name}: `, ''))));
      return wait;
    })) : null,
    others.length ? h('div', { class: 'files others', role: 'list', 'aria-label': 'Files' }, others.map((f) => chip(f, f.why))) : null,
  ];
}

/** The person's own words in a message with its files under them. */
const saidEl = (text, cls) => {
  const files = filesRow(text);
  return h('div', { class: `${cls}${files ? ' withfiles' : ''}` }, blocksEl(parseMarkdown(files ? wordsOf(text) : text), true), files);
};

/** What it means for these pictures that the model picked (none or auto: Auto) sees none, and why it does not ('': it does, or nobody knows yet); `issue`: they are attached to the issue in Jira. */
function blindText(model, pictures, issue = false) {
  if (!pictures) return '';
  const there = issue ? `the issue has ${pictures === 1 ? 'one' : 'some'}` : pictures === 1 ? 'there is one' : 'there are some';
  const all = S.status?.models ?? [];
  const own = model && model !== 'auto' ? model : '';
  const mine = own ? all.filter((m) => m.name === own || m.key === own) : all;
  if (!mine.length || mine.some((m) => m.images !== false)) return '';
  // (of several models each has its own reason: the table of Settings › Models says it)
  const u = mine.length === 1 ? mine[0].unseeing : undefined;
  // its server may have been started anew since
  if (u?.tried) return `${modelLabel(mine[0].name)} did not see pictures so far: ${u.why}. ${pictures === 1 ? 'This one is' : 'These are'} tried all the same; refused again, the model is only told that ${there}.`;
  if (mine.some((m) => m.unseeing?.tried)) return `${own ? `${modelLabel(own)} did not see pictures` : 'None of your models saw pictures'} so far (Settings › Models says why): it may be that the model is only told that ${there}.`;
  const what = own ? `${modelLabel(own)} does not see pictures: it is told that ${there}. Pick another model, or Auto.` : `None of your models sees pictures: the model is told that ${there}.`;
  return u ? `${what} Why: ${u.why}.` : what;
}

/** Under a message: the model works on it without these pictures, and why. */
function unseenText(t) {
  const { model, n, of, why, blind } = t.unseen;
  const what = n < of ? `${n} of the ${of} pictures` : n === 1 ? 'the picture' : 'the pictures';
  return `${modelLabel(model)} did not get ${what}${blind ? `: it does not see pictures${why ? ` (${why})` : ''}` : why ? ` – ${why}` : ''}.`;
}

/** the boxes files were attached in: a box that left the screen lets go of what was attached there and not sent */
const FILE_BOXES = new Set();
function leftBoxes() {
  for (const b of FILE_BOXES) {
    // (one that is being made is not on the screen yet)
    if (b.el.isConnected) b.shown = true;
    if (b.el.isConnected || !b.shown) continue;
    FILE_BOXES.delete(b);
    b.leave();
  }
}

/**
 * What goes with a box one writes in: + (Skills, File – the file chooser at once where no skill applies), a file pasted
 * into the box or dropped on `zone`, and what is attached so far above the text. `skills`: reads the skills that apply;
 * `model`: the model picked for what is written here ('' or none: Auto); `changed`: other files are attached now;
 * `tell`: whoever keeps what is in the box is told now – a file is let go of after this; `pictures`: how many go along
 * from elsewhere (those attached to the issue).
 */
function attachments(input, { skills, model, changed, tell, pictures } = {}) {
  let items = [];
  let n = 0;
  /** what is written here is on its way */
  let sending = false;
  /** the box is not on the screen any more */
  let left = false;
  const strip = h('div', { class: 'files', role: 'list', 'aria-label': 'Attached files' });
  const warn = h('div', { class: 'fwarn', role: 'status' });
  const el = h('div', { class: 'attached' }, strip, warn);
  const most = () => S.status?.fileLimits?.perMessage ?? 10;
  const textOf = (words, those) => [words.trim(), those.filter((x) => x.f && !x.gone).map((x) => x.f.mark).join(' ')].filter(Boolean).join('\n\n');
  const letGo = (x) => {
    x.gone = true;
    // (the app keeps one that was sent)
    if (x.f) void call('files.remove', { id: x.f.id }).catch(() => undefined);
  };
  // (what is on its way is not let go: it is when it did not arrive)
  const box = { el, leave: () => { left = true; tell?.(); items.filter((x) => !x.going && !x.gone).forEach(letGo); } };
  const enter = () => {
    left = false;
    FILE_BOXES.add(box);
    leftBoxes();
  };
  const paint = () => {
    set(strip, items.map((x) => {
      const off = h('button', { class: 'foff', type: 'button', title: 'Remove', 'aria-label': `Remove ${x.name}`, html: ICON.x, onclick: () => remove(x) });
      if (x.why) return h('span', { class: 'fchip bad', role: 'listitem', title: x.why }, icon('file', 'ficon'), h('span', { class: 'fname' }, h('b', {}, x.name), h('small', {}, x.why)), off);
      if (!x.f) return h('span', { class: 'fchip', role: 'listitem', 'aria-busy': 'true' }, mark('running', 'reading'), h('span', { class: 'fname' }, h('b', {}, x.name), h('small', {}, 'Reading …')), off);
      return fileChip(x.f, off);
    }));
    look();
    changed?.();
  };
  /** a model that sees no pictures is told of before anything is sent */
  function look() {
    const [here, there] = [items.filter((x) => x.f?.kind === 'image').length, pictures?.() ?? 0];
    warn.textContent = blindText(model?.(), here + there, !here);
    el.classList.toggle('has', items.length > 0 || !!warn.textContent);
  }
  const remove = (x) => {
    items = items.filter((y) => y !== x);
    tell?.();
    letGo(x);
    paint();
    input.focus();
  };
  async function read(x, file) {
    const path = api.pathOf(file) || undefined;
    try {
      const limit = S.status?.fileLimits?.bytes ?? Infinity;
      // (a folder, or a file that went: the app says what it is)
      const pic = file.size > limit ? undefined : await seePicture(file).catch((e) => { if (!path) throw e; return undefined; });
      const data = path || file.size > limit ? {} : { data: new Uint8Array(await file.arrayBuffer()) };
      const f = await call('files.add', { name: x.name, ...(path ? { path } : { bytes: file.size, ...data }), ...pic });
      if (x.gone) return void call('files.remove', { id: f.id }).catch(() => undefined);
      x.f = await fileInfo(f.id);
    } catch (e) {
      // (its name is on the chip)
      x.why = String(e.message || e).replace(`${x.name}: `, '');
    }
    if (!x.gone) paint();
  }
  function attach(files) {
    const room = Math.max(0, most() - items.filter((x) => !x.why).length);
    if (files.length > room) toast(`A message takes ${most()} files at most – ${plural(files.length - room, 'file')} left out.`, true);
    for (const file of files.slice(0, room)) {
      // (a picture from the clipboard is always called image.png)
      const x = { name: !api.pathOf(file) && /^image\.\w+$/.test(file.name) ? `Pasted picture ${++n}${/\.\w+$/.exec(file.name)[0]}` : file.name || 'file' };
      items.push(x);
      x.ready = read(x, file);
    }
    enter();
    paint();
  }
  const choose = () => {
    const pick = h('input', { type: 'file', multiple: true, 'data-pick-files': '', style: 'display:none' });
    const end = () => pick.remove();
    pick.addEventListener('change', () => { attach([...pick.files]); end(); input.focus(); });
    pick.addEventListener('cancel', () => { end(); input.focus(); });
    document.body.append(pick);
    pick.click();
  };
  const plus = h('button', { class: 'iconbtn ghost plusbtn', type: 'button', title: skills ? 'Add a skill or a file' : 'Add a file', 'aria-label': skills ? 'Add' : 'Add a file', ...(skills ? { 'aria-haspopup': 'menu' } : {}), onclick: async (e) => {
    const btn = e.currentTarget;
    if (!skills) return choose();
    const all = await skills().catch(() => []);
    popMenu(btn, 'Add', [{ text: 'Skills', icon: 'skills', items: skillItems(input, all) }, ['File', choose, '', { icon: 'file', hint: 'Ctrl+V' }]]);
  } }, icon('attach'));
  if (skills) skillList(input, skills);
  input.addEventListener('paste', (e) => {
    const files = filesOf(e.clipboardData, api.pathOf);
    if (!files.length || input.disabled) return;
    e.preventDefault();
    attach(files);
  });
  return {
    el,
    plus,
    /** files dropped on `zone` go with this box (`box`: what is lit while they are over it) */
    dropOn: (zone, box = zone) => {
      const files = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files') && !input.disabled;
      const lit = (on) => box.classList.toggle('dropping', on);
      zone.addEventListener('dragenter', (e) => { if (files(e)) lit(true); });
      // (what was under the pointer may have been drawn anew: only where it goes to counts)
      zone.addEventListener('dragleave', (e) => { if (!zone.contains(e.relatedTarget)) lit(false); });
      zone.addEventListener('dragover', (e) => {
        if (!files(e)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'copy';
      });
      zone.addEventListener('drop', (e) => {
        if (!files(e)) return;
        e.preventDefault();
        e.stopPropagation();
        lit(false);
        attach([...e.dataTransfer.files]);
        input.focus();
      });
    },
    /**
     * Send what is written here with its files, each read by now: `fn` gets the text. What it gives is given back as
     * { done } and the box is empty again, but for what came meanwhile. When it fails, says false, or a file turns out
     * unreadable that was being read when Send was pressed, all stays as it was (an error is shown). One at a time: a
     * second Enter while a file is read does nothing. `empty`: with nothing written, too; `here`: not when the box left
     * the screen while its files were read (Cancel).
     */
    send: async (btn, fn, { empty = false, here = false } = {}) => {
      if (sending) return undefined;
      if (!empty && !input.value.trim() && !items.some((x) => !x.why)) return void input.focus();
      sending = true;
      const mine = [...items];
      const words = input.value;
      const late = mine.filter((x) => !x.f && !x.why);
      for (const x of mine) x.going = true;
      const sent = await act(btn, async () => {
        await Promise.all(mine.map((x) => x.ready));
        if (here && !el.isConnected) return undefined;
        const bad = late.filter((x) => x.why && !x.gone);
        if (bad.length) throw new Error(`Nothing was sent. ${bad.map((x) => `${x.name}: ${x.why}`).join(' · ')}`);
        const text = textOf(words, mine);
        if (!text && !empty) return void input.focus();
        // the box is empty from here on: what comes into it while this one is on its way is not of it, and stays
        const now = input.value;
        input.value = now.startsWith(words) ? now.slice(words.length).trimStart() : now.endsWith(words) ? now.slice(0, -words.length).trimEnd() : now;
        items = items.filter((x) => !mine.includes(x));
        let done = false;
        try {
          done = await fn(text);
        } finally {
          if (done === false) {
            input.value = input.value ? `${words}\n\n${input.value}` : words;
            items = [...mine.filter((x) => !x.gone), ...items];
          }
          input.dispatchEvent(new window.Event('input'));
          paint();
        }
        return done === false ? undefined : { done };
      });
      sending = false;
      for (const x of mine) x.going = false;
      if (left) box.leave();
      return sent;
    },
    /** `words` with the files attached here, or with `those`: what is sent */
    text: (words, those = items) => textOf(words, those),
    /** the files a text names, to be attached again (putIn) */
    of: async (text) => (await Promise.all(filesIn(text).map(async ({ id, name }) => ({ name, f: await fileInfo(id).catch(() => undefined) })))).filter((x) => x.f && !x.f.gone),
    putIn: (those) => {
      items = [...those, ...items];
      if (items.length) enter();
      paint();
    },
    /** what is attached is put aside (not let go) */
    takeOut: () => {
      const had = items;
      items = [];
      paint();
      return had;
    },
    look,
  };
}
// a file dropped beside the boxes does nothing (the window would open it)
for (const type of ['dragover', 'drop']) window.addEventListener(type, (e) => {
  if (![...(e.dataTransfer?.types ?? [])].includes('Files')) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'none';
});

/** A note's box in a window: the files, the text, with + (Skills, File) under it. */
function noteBox(text, skills, model, pictures) {
  const files = attachments(text, { skills, model, pictures });
  const el = h('div', { class: 'notebox' }, files.el, text, h('div', { class: 'row' }, files.plus));
  files.dropOn(el);
  return { el, files };
}

function workLog(maxHeight) {
  const follow = h('input', { type: 'checkbox', checked: true, style: 'width:14px;height:14px' });
  const prog = h('span', { style: 'display:contents' });
  let snap;
  const copy = h('button', { class: 'btn small', onclick: (e) => act(e.currentTarget, async () => {
    const { text } = await call('log.text', { log: snap });
    await api.copy(text);
    toast('The log is on the clipboard.');
  }) }, 'Copy log');
  const log = h('div', { class: 'log', role: 'log', 'aria-label': 'Every stage, step by step', style: `max-height:${maxHeight}px` });
  // folded stages (by id), kept across updates
  const folded = new Set();
  const foldAll = h('button', { class: 'btn small', 'data-fold-all': '', onclick: () => {
    const ids = (snap?.stages ?? []).map((st) => st.id);
    const close = ids.some((id) => !folded.has(id));
    for (const id of ids) {
      if (close) folded.add(id);
      else folded.delete(id);
    }
    update(snap);
  } }, 'Collapse all');
  const el = h('div', { class: 'worklog' }, h('div', { class: 'bar' }, prog, h('span', { class: 'grow' }), h('label', {}, follow, 'Follow the end'), foldAll, copy), log);
  // only the user's own scrolling (wheel, keys, the scroll bar) changes following: scrolling up stops it,
  // back at the end it follows again; the log growing or being redrawn never switches it off
  // byUser: the user has touched the log since the page last scrolled it; setTop: where the page put it
  let byUser = false;
  let setTop = -1;
  const userScroll = () => {
    byUser = true;
    setTop = -1;
  };
  for (const ev of ['wheel', 'touchmove', 'keydown', 'pointerdown']) log.addEventListener(ev, userScroll, { passive: true });
  // a wheel or a key up is the user's wish at once: a redraw that lands before its scroll event
  // (and sticks to the end again) does not undo it
  const up = () => {
    if (log.scrollHeight > log.clientHeight && follow.checked) follow.checked = false;
  };
  log.addEventListener('wheel', (e) => e.deltaY < 0 && up(), { passive: true });
  log.addEventListener('keydown', (e) => ['ArrowUp', 'PageUp', 'Home'].includes(e.key) && up());
  log.addEventListener('scroll', () => {
    if (!byUser || log.scrollTop === setTop) return;
    const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 8;
    if (follow.checked !== atEnd) follow.checked = atEnd;
  });
  // ticking it goes to the end at once
  follow.addEventListener('change', () => stick());
  const part = partsOf();
  /** the steps already drawn: a step stays the same object while nothing of it changes (sameSteps) */
  const drawn = new WeakMap();
  const stepEl = (l) => {
    let node = drawn.get(l);
    if (!node) {
      node = h('div', { class: `step t-${l.k}${l.dim ? ' dim' : ''}` },
        h('h3', {}, h('span', { class: 'tt' }, l.t), h('span', { class: 'tag' }, TAG[l.k] ?? l.k.toUpperCase()), h('span', { class: 'what' }, l.what),
          l.link ? h('button', { class: 'btn small open-link', type: 'button', title: l.link, onclick: () => api.openExternal(l.link) }, /merge request/i.test(l.what) ? 'Open merge request' : 'Open') : null),
        logLines(l));
      drawn.set(l, node);
    }
    return node;
  };
  function update(s) {
    snap = s;
    if (!s) return;
    setInPlace(prog, s.stages.map((st) => part(`prog ${st.id}`, `${st.st} ${st.name}`, () => h('span', { class: `prog st-${st.st}` }, h('b', { 'aria-hidden': 'true' }, MARK[st.st]), st.name, h('span', { class: 'sr' }, ` – ${WORD[st.st]}`)))));
    setText(foldAll, s.stages.length && s.stages.every((st) => folded.has(st.id)) ? 'Expand all' : 'Collapse all');
    const top = log.scrollTop;
    setInPlace(log,
      s.stages.map((st) => {
        const shut = folded.has(st.id);
        const toggle = () => {
          if (shut) folded.delete(st.id);
          else folded.add(st.id);
          follow.checked = false;
          update(snap);
          [...log.querySelectorAll('.stage')].find((x) => x.dataset.stage === st.id)?.querySelector('.fold')?.focus();
        };
        const sec = part(`stage ${st.id}`, '', () => h('section', { 'data-stage': st.id }));
        sec.className = `stage${shut ? ' folded' : ''}`;
        const hidden = shut && st.lines.length ? st.lines.length : 0;
        const time = part(`time ${st.id}`, '', () => h('span', { class: 'time' }));
        setText(time, st.time);
        const head = part(`head ${st.id}`, JSON.stringify([shut, st.st, st.name, st.summary, hidden]), () => h('h2', { class: 'st' },
          h('button', { class: 'fold', type: 'button', 'aria-expanded': String(!shut), title: shut ? 'Expand' : 'Collapse', onclick: toggle },
            h('span', { class: 'chev', 'aria-hidden': 'true' }, '▾'),
            h('span', { class: `mark st-${st.st}`, 'aria-hidden': 'true' }),
            h('span', { class: 'name', style: `color:${st.st === 'next' ? 'var(--dim)' : st.st === 'failed' ? 'var(--red)' : st.st === 'warn' ? 'var(--orange)' : STAGE_COLOR[st.id]}` }, `${MARK[st.st]} ${st.name}`)),
          h('span', { class: 'sum' }, st.summary, hidden ? h('span', { class: 'hidden-n' }, ` · ${hidden} step${hidden === 1 ? '' : 's'} hidden`) : null),
          time));
        return setInPlace(sec, head, shut ? null : st.lines.map(stepEl));
      }),
    );
    if (follow.checked) stick();
    else if (log.scrollTop !== top) {
      log.scrollTop = top;
      setTop = log.scrollTop;
    }
  }
  /** at the end when following (also after the log is put on the page) */
  function stick() {
    if (!follow.checked) return;
    byUser = false;
    log.scrollTop = log.scrollHeight;
    setTop = log.scrollTop;
    // again once the page has laid it out (a log just put on the page has no height yet)
    window.requestAnimationFrame(() => {
      if (!follow.checked) return;
      log.scrollTop = log.scrollHeight;
      setTop = log.scrollTop;
    });
  }
  return { el, update, stick };
}

/** Paths and `commands` in a step's text as code; the rest as it is. */
function stepText(text) {
  const out = [];
  const re = /`([^`]+)`|((?:[\w.-]+\/)*[\w-]+\.[A-Za-z][A-Za-z0-9]{0,6}\b(?::\d+(?:-\d+)?)?)/g;
  let at = 0;
  for (let m; (m = re.exec(text)); ) {
    if (m.index > at) out.push(text.slice(at, m.index));
    out.push(h('code', {}, m[1] ?? m[2]));
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}
const capital = (t) => (t ? t[0].toUpperCase() + t.slice(1) : t);

/**
 * The work of a project session as part of the conversation: each stage a heading with its summary
 * (a finished one folded to its line), its steps in plain words under it, a step's detail (the
 * command and its output, the diff) when it is clicked. Full log opens the whole log, as the Jira
 * work shows it.
 */
function flowLog(opts = {}) {
  let snap;
  // what the user opened or closed (stage id → open); otherwise a running or failed stage is open
  const choice = new Map();
  const allSteps = new Set();
  const openStep = new Set();
  const LAST = 8;
  const body = h('div', { class: 'fstages' });
  let full;
  const fullBtn = h('button', { class: 'btn small fulllog', type: 'button', onclick: () => showFull() }, 'Full log');
  // while the turn works: its time and Stop in the box's head (what it does now is the last step in it)
  const live = h('div', { class: 'flive' });
  const el = h('div', { class: 'flow', 'aria-label': 'The work, stage by stage' }, live, body, fullBtn);
  function setLive(node) {
    setInPlace(live, node);
    el.classList.toggle('live', !!node);
  }
  function showFull() {
    if (full) return;
    const wl = workLog(Math.max(300, window.innerHeight - 220));
    const close = () => {
      back.remove();
      full = undefined;
    };
    // one row on top: the name, the log's own buttons (follow, fold, copy) and × – no line between them
    const tools = wl.el.querySelector(':scope > .bar');
    const back = h('div', { class: 'modal-back', onclick: (e) => e.target === back && close() },
      h('div', { class: 'modal wide fulllogm', role: 'dialog', 'aria-label': 'Full log' },
        h('header', {}, h('b', {}, 'Full log'), tools, h('button', { class: 'iconbtn ghost', type: 'button', title: 'Close (Esc)', 'aria-label': 'Close', onclick: close }, icon('x'))), wl.el));
    const esc = (e) => {
      if (e.key !== 'Escape' || !back.isConnected) return;
      document.removeEventListener('keydown', esc, true);
      close();
    };
    document.addEventListener('keydown', esc, true);
    document.body.append(back);
    full = { wl };
    wl.update(snap);
    wl.stick();
  }
  const part = partsOf();
  /** the steps already drawn (a step stays the same object while nothing of it changes – sameSteps) */
  const drawn = new WeakMap();
  function stepEl(l, key) {
    const shown = openStep.has(key);
    const had = drawn.get(l);
    if (had?.key === key && had.shown === shown) return had.node;
    const diff = /^(edit|write)$/.test(l.k) ? changesOf(l.logs) : [];
    const plus = diff.filter((g) => g.startsWith('+')).length;
    const minus = diff.filter((g) => g.startsWith('-')).length;
    const row = [h('span', { class: `fdot k-${l.k}`, 'aria-hidden': 'true' }), h('span', { class: 'ftxt' }, ...stepText(capital(l.what))),
      plus || minus ? h('span', { class: 'fdiff' }, h('span', { class: 'plus' }, `+${plus}`), ' ', h('span', { class: 'minus' }, `−${minus}`)) : null,
      l.link ? h('button', { class: 'btn small open-link', type: 'button', title: l.link, onclick: (e) => {
        e.stopPropagation();
        api.openExternal(l.link);
      } }, /merge request/i.test(l.what) ? 'Open merge request' : 'Open') : null];
    const node = h('div', { class: `fstep${l.dim ? ' dim' : ''}${l.k === 'fail' ? ' bad' : l.k === 'warn' ? ' warnl' : ''}` },
      l.logs.length ? h('button', { class: 'fline', type: 'button', 'aria-expanded': String(shown), title: shown ? 'Hide the detail' : 'Show the detail', onclick: () => {
        if (shown) openStep.delete(key);
        else openStep.add(key);
        update(snap);
      } }, ...row) : h('div', { class: 'fline' }, ...row),
      shown ? h('div', { class: 'fdetail mono' }, logLines(l)) : diff.length ? editCard(l, diff) : null);
    drawn.set(l, { key, shown, node });
    return node;
  }
  function steps(st) {
    const lines = st.lines;
    const more = lines.length > LAST && !allSteps.has(st.id) ? lines.length - LAST : 0;
    const moreBtn = part(`more ${st.id}`, '', () => h('button', { class: 'fmore', type: 'button', onclick: () => {
      allSteps.add(st.id);
      update(snap);
    } }));
    setText(moreBtn, `${more} earlier step${more === 1 ? '' : 's'}`);
    return setInPlace(part(`steps ${st.id}`, '', () => h('div', { class: 'fsteps' })), more ? moreBtn : null, lines.slice(more).map((l, j) => stepEl(l, `${st.id}:${more + j}`)));
  }
  /** a folded stage keeps its edits in sight: the last files it changed, each with its first lines */
  const foldedOf = new Map();
  function folded(st) {
    const last = new Map();
    for (const l of st.lines) if (/^(edit|write)$/.test(l.k) && l.logs?.length) last.set(l.what, l);
    if (!last.size) return null;
    const shown = [...last.values()].slice(-3);
    const had = foldedOf.get(st.id);
    if (had && had.size === last.size && sameList(had.shown, shown)) return had.node;
    const node = h('div', { class: 'fedits' },
      last.size > shown.length ? h('button', { class: 'linkbtn', type: 'button', onclick: () => opts.viewDiff?.() }, `${last.size - shown.length} more file${last.size - shown.length === 1 ? '' : 's'} – View diff`) : null,
      shown.map((l) => editCard(l, changesOf(l.logs))));
    foldedOf.set(st.id, { size: last.size, shown, node });
    return node;
  }
  /** an edit in the flow, where it happened: its first lines; View diff shows all */
  function editCard(l, diff) {
    const m = /`([^`]+)`|((?:[\w.-]+\/)*[\w-]+\.[A-Za-z][A-Za-z0-9]{0,6})\b/.exec(l.what);
    const f = m?.[1] ?? m?.[2] ?? '';
    const lang = langOfPath(f);
    const MAX = 12;
    return h('div', { class: 'ccard', 'data-file': f },
      h('div', { class: 'diff mono ccbody' }, h('div', { class: 'dlines' }, diff.slice(0, MAX).map((g) => diffLine(g, lang)))),
      diff.length > MAX ? h('button', { class: 'linkbtn ccmore', type: 'button', onclick: () => opts.viewDiff?.() }, `${diff.length - MAX} more lines – View diff`) : null);
  }
  function update(s) {
    snap = s;
    full?.wl.update(s);
    if (!s) return;
    setInPlace(body, s.stages.map((st) => {
      const pending = st.st === 'next';
      const plain = pending || !st.lines.length;
      const open = !pending && (choice.get(st.id) ?? ['running', 'failed', 'waiting'].includes(st.st)) && st.lines.length > 0;
      const sec = part(`stage ${st.id}`, '', () => h('section', { 'data-stage': st.id }));
      sec.className = `fstage st-${st.st}${pending ? ' next' : ''}`;
      // the head stays while the stage works: its time and its count of steps change every second under the pointer
      const head = part(`head ${st.id}`, JSON.stringify([plain, st.st, st.name, open]), () => {
        const kids = [
          h('span', { class: 'chev', 'aria-hidden': 'true' }, plain ? '' : open ? '▾' : '▸'),
          h('span', { class: `mk st-${st.st}`, 'aria-hidden': 'true' }, MARK[st.st]),
          st.name ? h('b', {}, st.name) : null,
          h('span', { class: 'sr' }, ` – ${WORD[st.st]}`),
          h('span', { class: 'sum' }),
          h('span', { class: 'tm' }),
        ];
        return plain ? h('div', { class: 'sth' }, ...kids) : h('button', { class: 'sth', type: 'button', 'aria-expanded': String(open), onclick: () => {
          choice.set(st.id, !open);
          update(snap);
        } }, ...kids);
      });
      setText(head.querySelector('.sum'), st.summary);
      setText(head.querySelector('.tm'), pending ? '' : st.time);
      return setInPlace(sec, head, open ? steps(st) : folded(st));
    }));
  }
  return { el, update, setLive, stick: () => full?.wl.stick(), full: () => showFull() };
}

// ---------- session ----------

// ---------- formatted text: Markdown, Jira markup, coloured code ----------

/** Code as coloured spans (text nodes only – nothing of it is read as HTML). */
function tokensEl(tokens) {
  return tokens.map((t) => (t.c ? h('span', { class: `tk-${t.c}` }, t.v) : document.createTextNode(t.v)));
}

async function copyText(text, btn) {
  // through the app (the system clipboard), like Copy log
  await api.copy(text);
  if (btn) {
    btn.textContent = 'Copied';
    setTimeout(() => (btn.textContent = 'Copy'), 1200);
  }
}

/** A code block: its language and Copy on top, the code coloured below. */
function codeBlock(code, lang) {
  const copy = h('button', { type: 'button', class: 'cbcopy', 'aria-label': 'Copy the code', onclick: (e) => copyText(code, e.currentTarget) }, 'Copy');
  return h('div', { class: 'cb', 'data-lang': lang || 'text' }, h('div', { class: 'cbh' }, h('span', {}, langLabel(lang) || 'Text'), copy), h('pre', {}, tokensEl(highlight(code, lang))));
}

/**
 * Inline parts (bold, code, links …). `mention`: a person's own text, a formula in it stays as it was written – true, or
 * the mention it has (@kurultay{…}), which is marked as a whole, its link included.
 */
function inlineEl(text, mention) {
  const parts = (t) => inline(t, !!mention).map((p) => {
    if (p.k === 'code') return h('code', {}, p.v);
    if (p.k === 'b') return h('b', {}, p.v);
    if (p.k === 'i') return h('i', {}, p.v);
    if (p.k === 'a') return h('a', { href: p.href, title: p.href }, p.v);
    return document.createTextNode(p.v);
  });
  if (!mention || mention === true) return parts(text);
  const out = [];
  let last = 0;
  for (const m of text.matchAll(mentionRe(mention))) {
    out.push(...parts(text.slice(last, m.index)), h('span', { class: 'mention' }, m[0]));
    last = m.index + m[0].length;
  }
  return [...out, ...parts(text.slice(last))];
}

/** Blocks of parseMarkdown / parseJira as elements. */
function blocksEl(blocks, mention, from = 0) {
  return blocks.map((b, i) => {
    const bi = from + i;
    if (b.k === 'h') return h(`h${Math.min(6, b.level + 2)}`, { class: 'mdh' }, inlineEl(b.text, mention));
    if (b.k === 'p') return h('p', {}, inlineEl(b.text, mention));
    if (b.k === 'code') return codeBlock(b.code, b.lang);
    if (b.k === 'quote') return h('blockquote', {}, inlineEl(b.text, mention));
    if (b.k === 'hr') return h('hr');
    // (each item names its block and place: a plan's comments stand beside its steps)
    if (b.k === 'ul' || b.k === 'ol') return h(b.k, { ...(b.k === 'ol' && b.items[0]?.n > 1 ? { start: String(b.items[0].n) } : {}) }, b.items.map((it, ii) => h('li', { 'data-b': String(bi), 'data-i': String(ii), style: it.depth ? `margin-left:${it.depth * 18}px` : undefined }, inlineEl(it.text, mention))));
    if (b.k === 'table') return h('div', { class: 'tablewrap' }, h('table', {}, h('thead', {}, h('tr', {}, b.head.map((c) => h('th', {}, inlineEl(c, mention))))), h('tbody', {}, b.rows.map((r) => h('tr', {}, r.map((c) => h('td', {}, inlineEl(c, mention))))))));
    if (b.k === 'meta') return b.rows.length ? h('div', { class: 'tablewrap' }, h('table', { class: 'meta' }, h('tbody', {}, b.rows.map(([k, v]) => h('tr', {}, h('th', {}, k), h('td', {}, v)))))) : null;
    return null;
  });
}

/** Markdown text (an answer, a plan, a message, a SKILL.md) as formatted elements. */
function markdownEl(text, cls = 'md') {
  return h('div', { class: cls }, blocksEl(parseMarkdown(text)));
}

function renderAnswer(text) {
  return markdownEl(text, 'answer md');
}

/** The answer of a running turn as it comes (the turn's answer takes its place once the turn ends). */
function streamEl(text) {
  return h('div', { class: 'streaming', 'data-streaming': '', 'aria-live': 'polite', 'aria-busy': 'true' }, renderAnswer(text));
}

/**
 * The text so far in its place: the blocks (paragraphs, lists, code) that are already there stay, only the ones from
 * the first that changed are drawn – mostly the last one, which the text goes on in.
 */
const streamedBlocks = new WeakMap();
function streamInto(place, text) {
  const blocks = parseMarkdown(text);
  const sigs = blocks.map((b) => JSON.stringify(b));
  const box = place.firstElementChild;
  let had = box && streamedBlocks.get(box);
  if (!had) {
    const fresh = streamEl('');
    had = { sigs: [], nodes: [], answer: fresh.querySelector('.answer') };
    streamedBlocks.set(fresh, had);
    set(place, fresh);
  }
  let same = 0;
  while (same < sigs.length && sigs[same] === had.sigs[same]) same++;
  for (const n of had.nodes.splice(same)) n?.remove();
  const more = blocksEl(blocks.slice(same), undefined, same);
  add(had.answer, more);
  had.nodes.push(...more);
  had.sigs = sigs;
  return place;
}

/** One line of a diff: its +/− kept, the code after it coloured in the file's language. */
function diffLine(line, lang) {
  const kind = line.startsWith('+++') || line.startsWith('---') ? 'file' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : line.startsWith('@@') ? 'hunk' : 'ctx';
  if (kind === 'file' || kind === 'hunk' || !lang || !line) return h('div', { class: `dl ${kind}` }, line || ' ');
  return h('div', { class: `dl ${kind}` }, h('span', { class: 'dm' }, line.slice(0, 1)), tokensEl(highlight(line.slice(1), lang)));
}

function sessionScreen(id, projectArg, opts = {}) {
  let data;
  let picker;
  // what is drawn of each turn (turn id → its element, its parts, its log)
  const views = new Map();
  const pendingPart = partsOf();
  const titleEl = h('h1', {}, id ? '' : 'New session');
  const projSelect = h('select', { 'aria-label': 'Project' });
  // nothing above the middle but the session's name: its actions are on the Session tab of the right bar
  const head = h('header', { class: 'sessionhead' }, h('div', { class: 'titles' }, titleEl), h('span', { class: 'grow' }));
  const turns = h('div', { class: 'turns' });
  // at its end the conversation follows what comes. Its room changes too (the window, the box under it while the agent
  // asks): one that was at its end stays there – left a little above it, it would follow no more and the bar would creep up
  const nearEnd = () => turns.scrollHeight - turns.scrollTop - turns.clientHeight < 40;
  let following = true;
  // (a scroll said late, once the room has changed already, is no scroll away from the end: the observer comes after it)
  let room = '';
  const roomNow = () => `${turns.clientWidth} ${turns.clientHeight}`;
  const look = () => { if (roomNow() === room) following = nearEnd(); };
  turns.addEventListener('scroll', look, { passive: true });
  // (a step opened at the end makes the conversation longer with no scroll: read there, it is not at its end)
  turns.addEventListener('click', () => window.requestAnimationFrame(look));
  new window.ResizeObserver(() => {
    const was = Number(room.split(' ')[1]);
    room = roomNow();
    if (!following) return;
    // (the room made under a question gets lower and higher with it: the question stays where it is, in sight)
    const under = parseFloat(turns.style.paddingBottom) + turns.clientHeight - was;
    turns.style.paddingBottom = under > 24 ? `${under}px` : '';
    turns.scrollTop = turns.scrollHeight;
  }).observe(turns);
  // (a scroll is in whole pixels, a step is not: the part of one that is missing is made up for at the next step)
  let off = 0;
  /**
   * Before the conversation is drawn: how to put its place right after. What waits for an answer stays where it is on the
   * screen – a step that came in above it moved its buttons away from under the pointer –; else, at its end, the
   * conversation follows what comes. (One too short to scroll gets room at its end for it, until the answer.)
   */
  function holdPlace() {
    const atEnd = nearEnd();
    const box = turns.getBoundingClientRect();
    const card = turns.querySelector('.qmsg, .result.wait');
    const was = card?.getBoundingClientRect();
    const seen = !!was && was.top < box.bottom && was.bottom > box.top;
    const endOf = () => turns.lastElementChild.getBoundingClientRect().bottom;
    const under = seen ? endOf() - was.bottom : 0;
    return () => {
      const now = seen && turns.contains(card) ? card.getBoundingClientRect() : undefined;
      // (something new under it, like a message that waits: that is what one wants to see)
      if (!now || (atEnd && endOf() - now.bottom > under + 1)) {
        off = 0;
        turns.style.paddingBottom = '';
        if (atEnd) turns.scrollTop = turns.scrollHeight;
        return;
      }
      const moved = now.top - was.top + off;
      // (no more than it needs: the end is where it stands then, and what follows the end leaves it there)
      const room = Math.floor(moved + box.bottom - endOf());
      turns.style.paddingBottom = room > 24 ? `${room}px` : '';
      turns.scrollTop += moved;
      off = card.getBoundingClientRect().top - was.top + off;
    };
  }
  // one box (Qwen Code): a question, a plan or a task – the agent reads from the message what to do
  const placeholder = () => opts.fix ? `Write to the agent about these comments … · ${sendHint()}` : `Ask, plan or describe a task · $ for skills · ${sendHint()}`;
  const input = h('textarea', { rows: '2', placeholder: placeholder(), 'aria-label': 'Message' });
  const setMode = () => {
    input.placeholder = placeholder();
  };
  const hint = h('span', { class: 'muted hint', style: 'font-size:12px' });
  const sendBtn = h('button', { class: 'send', 'aria-label': 'Send', onclick: () => send() }, icon('send'));
  // the model of the session: Auto (the best free one) or one the user picks
  let chosen = '';
  const modelBtn = h('button', { class: 'btn small modelbtn', 'aria-label': 'Model', title: 'The model of this session', onclick: () => pickModel() });
  /** Auto names the model it takes now: the first one that answers and does not work for Jira */
  const autoModel = () => (S.status?.models ?? []).find((m) => m.ok !== false && !m.jira)?.name;
  const showChoice = () => set(modelBtn, h('i', { class: 'mdot' }), h('span', {}, chosen ? modelLabel(chosen) : autoModel() ? `Auto · ${modelLabel(autoModel())}` : 'Auto'));
  showChoice();
  // the agent of the session: Settings › Agents › Sessions for a new one; changed here from the next task on
  let agentChosen = '';
  const agentSel = h('select', { class: 'modelsel agentsel', 'aria-label': 'Agent', title: 'The agent of this session' });
  const showAgent = () => {
    if (agentChosen && agentSel.querySelector(`option[value="${agentChosen}"]`)) agentSel.value = agentChosen;
    agentSel.disabled = !!data?.running;
    agentSel.title = data?.running ? 'The agent can be changed when the turn ends' : 'The agent of this session';
  };
  call('agents.list').then((d) => {
    const ok = d.agents.filter((a) => a.installed);
    set(agentSel, ...ok.map((a) => h('option', { value: a.id }, `Agent: ${a.title}`)));
    agentChosen ||= (ok.find((a) => a.uses.includes('session')) ?? ok[0])?.id ?? '';
    showAgent();
    void fit.look();
  }).catch(() => undefined);
  agentSel.addEventListener('change', () => act(null, async () => {
    const next = agentSel.value;
    if (id) {
      try {
        await call('sessions.setAgent', { id, agent: next });
      } catch (e) {
        showAgent();
        throw e;
      }
      toast(`From the next task on: ${agentSel.selectedOptions[0]?.textContent.replace(/^Agent: /, '') ?? next}.`);
    }
    agentChosen = next;
    void fit.look();
  }));
  // whether the agent has room to work in the model's window
  const fit = windowLine('session', () => ({ agent: agentChosen, model: chosen }));
  // + : a skill of the project or every project, put in the message as $name, or a file
  // (an issue's conversation: the skills of its project – its work tree is no project of the Skills screen)
  const files = attachments(input, {
    skills: async () => {
      if (data?.jira?.key) return issueSkills(data.jira.key);
      const root = rootOf();
      return (await call('skills.all')).skills.filter((k) => k.enabled !== false && (k.target === 'global' || k.target === root));
    },
    model: () => chosen,
    // (Kurultay keeps what came back into the box, with its files)
    changed: () => boxChanged(),
    tell: () => tellBox(),
  });
  // where the session works: the project and its branch (a new session picks the project here)
  const projChip = h('span', { class: 'projchip mono' });
  // while the agent asks: what the box answers (Esc writes to the agent instead, Answer brings it back)
  const answering = h('div', { class: 'answering', style: 'display:none' });
  const composer = h('div', { class: 'composer' }, answering, files.el, fit.el, input);
  const rootOf = () => (id ? data?.project : fixedProject?.path ?? projSelect.value);
  // a model test closes the box – unless an agent works here: what is written goes to it
  const lockForTest = () => {
    const testing = testingNow() && !data?.running;
    input.disabled = testing;
    sendBtn.disabled = testing;
    if (testing) input.placeholder = WAIT_TEST;
    else if (input.placeholder === WAIT_TEST) {
      setMode();
      syncComposer();
    }
  };
  // from Projects: the project is chosen already – no picker
  const fixedProject = !id && opts.fixed ? (S.projects ?? []).find((x) => x.path === projectArg) : undefined;
  // a folder is opened with the button beside the picker; with no project the picker has nothing to pick
  const openBtn = h('button', { class: 'btn small', type: 'button', onclick: (e) => act(e.currentTarget, async () => {
    const p = await openFolder();
    if (!p) return;
    projectArg = p;
    fillProjects();
  }) }, icon('folderPlus'));
  openBtn.title = 'Open project folder';
  openBtn.setAttribute('aria-label', 'Open project folder');
  openBtn.className = 'iconbtn ghost';
  const where = id || fixedProject ? projChip : h('span', { class: 'where' }, icon('folder'), projSelect, openBtn);
  composer.append(h('div', { class: 'row' }, files.plus, hint, h('span', { class: 'grow' }), where, agentSel, modelBtn, sendBtn));
  if (fixedProject) {
    titleEl.textContent = fixedProject.name;
    titleEl.title = fixedProject.path;
    projChip.textContent = `${fixedProject.name}${fixedProject.branch ? ` · ${fixedProject.branch}` : ''}`;
    projChip.title = fixedProject.path;
  }

  async function pickModel() {
    // one picker at a time
    if (document.querySelector('.modal[aria-label="Choose the model"]')) return;
    const close = () => back.remove();
    const body = h('div', { class: 'picker' });
    const back = h('div', { class: 'modal-back', onclick: (e) => e.target === back && close() },
      h('div', { class: 'modal', role: 'dialog', 'aria-label': 'Choose the model' },
        h('header', {}, h('b', {}, 'Choose the model of this session'), h('button', { class: 'btn small', onclick: close }, 'Close')), body));
    document.body.append(back);
    const choose = async (name) => {
      if (id) await call('sessions.setModel', { id, model: name });
      chosen = name;
      showChoice();
      files.look();
      void fit.look();
      close();
      if (id) toast(`From the next task on: ${name || 'Auto'}.`);
    };
    const fill = async () => {
      const d = await call('models.list');
      const cell = (st, text) => h('span', { class: `c-${st}` }, text);
      set(body,
        h('div', { class: 'modelgrid pick' },
          h('div', { class: 'tr th' }, ...['Model', 'Role', 'In use', 'Speed', 'First token', 'Tool calls', 'Pictures', 'Code edit', 'Context'].map((x) => h('span', {}, x))),
          h('button', { class: `tr pickrow${chosen ? '' : ' on'}`, 'data-model': 'auto', onclick: () => act(null, () => choose('')) }, h('b', {}, 'Auto'), h('span', { class: 'muted', style: 'grid-column:2/-1' }, `the best free model${d.best ? ` – now ${d.best}` : ''}`)),
          d.models.map((m) => {
            const u = m.usage;
            // the works on it are told: Auto takes a free model, a model chosen here is shared with them
            const by = worksOn(m);
            return h('button', { class: `tr pickrow${chosen === m.name ? ' on' : ''}`, 'data-model': m.name, title: by.length ? `also works for ${by.join(', ')} – chosen here, it is shared with them` : u.by.length ? `in use by: ${u.by.join(', ')}` : 'idle', onclick: () => act(null, () => choose(m.name)) },
              h('span', { class: 'mono', style: 'font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap', title: m.name }, modelLabel(m.name), modelLabel(m.name) !== m.name ? h('span', { class: 'muted', style: 'margin-left:8px;font-size:11.5px' }, m.name) : null, ...by.map((b) => h('span', { class: `jtag${/^Jira /.test(b) ? '' : ' worktag'}`, style: 'margin-left:8px' }, b))),
              h('span', { style: 'color:var(--text2)' }, roleWord(m.role)),
              h('span', { class: 'inuse' }, h('span', { class: 'ubar' }, h('span', { style: `width:${u.pct}%;background:${usageColor(u.pct)}` })), h('span', { class: 'muted', style: 'font-size:12px' }, `${u.active}/${u.capacity}`)),
              m.tokensPerSec ? cell(m.tokensPerSec < 20 ? 'warn' : 'ok', `${Math.round(m.tokensPerSec)} tok/s`) : cell('dash', '–'),
              m.ttftMs !== undefined ? cell(m.ttftMs > 2000 ? 'warn' : 'ok', `${(m.ttftMs / 1000).toFixed(1)} s`) : cell('dash', '–'),
              m.nativeTools === undefined ? cell('dash', '–') : m.nativeTools ? cell('ok', 'native') : cell('warn', 'text'),
              h('span', { title: m.unseeing?.why ?? '' }, m.images === undefined ? cell('dash', '–') : m.images ? cell('ok', 'yes') : cell('warn', 'no')),
              m.editFormat ? cell(m.editFormat === 'whole' ? 'warn' : 'ok', m.editFormat === 'tool' ? 'edit_file' : m.editFormat === 'whole' ? 'whole file' : m.editFormat) : cell('dash', 'not measured'),
              m.contextWindow ? cell('ok', `${Math.round(m.contextWindow / 1024)}K`) : cell('dash', '–'));
          })),
        h('p', { class: 'muted', style: 'margin:0;padding:12px 18px 16px;font-size:12px;line-height:1.6' }, 'Auto takes the best model no other work uses now (when every one is in use, the one with the fewest works). A model you choose here is used from the next task on, even when another work – the Jira work (Auto or Manual), a session, a review – runs on it: the two share it. Numbers from the last Quick test or Full probe (Settings › Models).'),
      );
    };
    picker = fill;
    back.addEventListener('remove', () => (picker = undefined));
    await fill().catch((e) => toast(e.message, true));
  }
  // (once the answers are on their way the box is for a message again, also before the window has read that the question
  // is over: a message that was put aside is in it, and Send sends that)
  const answersIt = () => !!asking && !asking.aside && !asking.sent();
  input.addEventListener('keydown', (e) => {
    if (answersIt() && e.key === 'Escape') {
      e.preventDefault();
      asking.aside = true;
      syncComposer();
      return;
    }
    // answering: Enter sends the answer (Shift+Enter is a new line)
    if (answersIt() && e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void asking.answer();
      return;
    }
    if (isSendKey(e)) {
      e.preventDefault();
      void send();
    }
  });
  // embedded: the card goes into the issue's side, as a part of it
  const aside = opts.embed ? h('div', { class: 'embedcard', 'aria-label': 'Session details' }) : h('aside', { class: 'details', 'aria-label': 'Session details' });
  let extra;
  // what the Git tab shows under its buttons (where the work is, Clean) – and of its merge request: comments waiting
  let gitExtra;
  let extrasSig;
  // a Jira issue's work In project: the issue's branch (its screen says it)
  let workBranch;
  // read only (a Jira issue's Auto work): the agent decides by itself – nothing to write here, the issue's note box is under it
  const conv = h('section', { class: `conv${id ? '' : ' fresh'}`, 'aria-label': 'Conversation' }, turns, opts.readOnly ? null : h('div', { class: 'box' }, composer));
  projSelect.addEventListener('change', () => lockForTest());
  // a file dropped anywhere on the conversation goes into its box
  if (!opts.readOnly) files.dropOn(conv, composer);
  // embedded (a Jira issue worked on with the person): the conversation only – the issue's screen has the head and the side
  const el = opts.embed ? conv : h('main', { class: 'screen' }, head, h('div', { class: 'sessionbody' }, conv, id ? rightBar(aside) : null));

  let wasTesting = testingNow();
  const here = stillHere(el);
  async function send() {
    if (answersIt()) return asking.answer();
    const sent = await files.send(sendBtn, async (text) => {
      if (!id) {
        const project = projSelect.value;
        if (!project) throw new Error('Open a project folder first.');
        return call('sessions.start', { project, text, model: chosen, agent: agentChosen });
      }
      // the core empties its copy of the box itself: what comes into it while this one is on its way – more is written, a
      // message comes back that was stopped – is not of it, and stays
      kept = false;
      try {
        return await call('sessions.send', { id, text });
      } catch (e) {
        kept = true;
        throw e;
      }
    });
    if (id) tellBox();
    if (!sent) return;
    if (!id) {
      // (the person may have gone to another screen while a file was read: the session is in its list)
      if (here()) location.hash = `#/s/${encodeURIComponent(sent.done.id)}`;
      return;
    }
    // what waits for the turn that runs is shown under it (Waiting): it is the next turn once this one ends
    await refresh();
    turns.scrollTop = turns.scrollHeight;
  }

  function fillProjects() {
    const projects = S.projects ?? [];
    // a project that is no longer there (deleted) is not picked: the first one is
    const want = [projectArg, projSelect.value].find((x) => x && projects.some((p) => p.path === x)) ?? projects[0]?.path ?? '';
    projSelect.disabled = !projects.length;
    set(projSelect, projects.length ? projects.map((p) => h('option', { value: p.path, selected: p.path === want, title: p.path }, `${p.name}${p.branch ? ` · ${p.branch}` : ''}`)) : h('option', { value: '' }, 'No project yet'));
  }

  /** a new session drawn before the projects were read: they are in its list once they came */
  function firstProject() {
    if (id || projSelect.value) return;
    fillProjects();
    lockForTest();
  }

  // a question the work waits on (e.g. go on without the submodules that could not be fetched)
  function questionBar() {
    const q = data.question;
    return h('div', { class: 'result wait question' }, h('span', { class: 'txt' }, q.text), h('button', { class: 'btn small', onclick: (e) => act(e.currentTarget, () => call('sessions.answer', { id, yes: false })) }, q.no), h('button', { class: 'btn small green', onclick: (e) => act(e.currentTarget, () => call('sessions.answer', { id, yes: true })) }, q.yes));
  }

  /**
   * The agent asks (ask_user, as in Qwen Code): one to four questions, each with its options (what
   * each means on hover and under it once chosen, the recommended one marked). A chosen option
   * answers its question (several where it allows them – Enter sends them), or the box under the
   * conversation answers the question it names; the answers go together once every question has one.
   */
  let asking;
  function askBar() {
    const qs = data.ask.questions;
    const key = JSON.stringify(qs);
    // (as it is: a button drawn anew between press and release loses the click)
    if (asking?.key === key) return asking.el;
    const picked = qs.map(() => new Set());
    const answers = qs.map(() => undefined);
    const cur = () => answers.findIndex((a) => a === undefined);
    const el = h('div', { class: 'qmsg', role: 'group', 'aria-label': 'The agent asks' });
    let sent = false;
    const reply = async () => {
      if (sent || cur() !== -1) return;
      sent = true;
      paint();
      try {
        await call('sessions.reply', { id, answers });
      } catch (e) {
        sent = false;
        paint();
        toast(e.message, true);
      }
    };
    // (a chosen option leaves what is in the box: it is not the answer)
    const settle = async (i, value) => {
      answers[i] = value;
      paint();
      syncComposer();
      await reply();
    };
    const answer = async () => {
      const i = cur();
      if (i < 0) return reply();
      const sent = await files.send(undefined, (text) => {
        // (answered with a click meanwhile)
        if (cur() !== i) return false;
        // (files with no word of their own go with the chosen options)
        const value = wordsOf(text).trim() ? text : [[...picked[i]].join(', '), text].filter(Boolean).join('\n\n');
        if (value) return value;
        input.focus();
        toast(qs[i].options.length ? 'Pick an option, or write your answer.' : 'Write your answer.');
        return false;
      }, { empty: true });
      if (sent) await settle(i, sent.done);
    };
    function paint() {
      const at = cur();
      const q = at < 0 ? undefined : qs[at];
      set(el,
        h('div', { class: 'who' }, `Kurultay asks${qs.length > 1 ? ` · ${qs.length} questions` : ''}`),
        ...qs.map((x, i) => {
          const done = answers[i] !== undefined;
          const desc = x.options.filter((o) => picked[i].has(o.label)).map((o) => o.description).filter(Boolean).join(' · ');
          return h('div', { class: `askq${done ? ' done' : i === at ? ' cur' : ''}`, role: 'group', 'aria-label': x.question },
            h('div', { class: 'qhead' }, qs.length > 1 ? h('span', { class: 'qn' }, `${i + 1}/${qs.length}`) : null, h('span', { class: 'jtag' }, x.header), h('span', { class: 'txt' }, x.question), x.multiSelect && !done ? h('span', { class: 'muted', style: 'font-size:11.5px' }, 'one or more') : null),
            done
              ? h('button', { class: 'qans', type: 'button', disabled: sent, title: 'Change this answer', onclick: () => {
                answers[i] = undefined;
                paint();
                syncComposer();
              } }, icon('check'), h('span', {}, titleOf(answers[i])))
              : x.options.length ? h('div', { class: 'opts' }, ...x.options.map((o) =>
                h('button', { class: 'opt', type: 'button', 'aria-pressed': String(picked[i].has(o.label)), title: o.description, onclick: () => {
                  if (x.multiSelect) {
                    if (picked[i].has(o.label)) picked[i].delete(o.label);
                    else picked[i].add(o.label);
                    paint();
                    syncComposer();
                    return;
                  }
                  picked[i] = new Set([o.label]);
                  void settle(i, o.label);
                } }, o.label, o.recommended ? h('span', { class: 'rec' }, 'recommended') : null))) : null,
            !done && desc ? h('div', { class: 'qdesc' }, desc) : null);
        }),
        h('div', { class: 'qfoot muted' }, sent ? 'Sending your answers …' : !q ? '' : !q.options.length ? 'Write your answer in the box below.' : q.multiSelect ? 'Pick one or more and press Enter, or write your own answer in the box below.' : 'Pick an option, or write your own answer in the box below.'));
    }
    asking = { key, el, paint, answer, aside: false, sent: () => sent, current: () => { const i = cur(); return i < 0 || sent ? undefined : { i, n: qs.length, q: qs[i], picked: picked[i].size }; } };
    paint();
    return el;
  }

  /** The box answers the agent's question while it asks; otherwise it is the box of the session. */
  function syncComposer() {
    if (asking && !data?.ask) asking = undefined;
    const c = asking && !asking.aside ? asking.current() : undefined;
    if (!!c !== composer.classList.contains('answering')) setAside(!!c);
    composer.classList.toggle('answering', !!c);
    if (c) {
      answering.style.display = '';
      set(answering, h('span', {}, 'Answering'), h('span', { class: 'to', title: c.q.question }, `${c.n > 1 ? `${c.i + 1}/${c.n} · ` : ''}${c.q.question.split('\n')[0]}`), h('span', { class: 'grow' }), h('button', { class: 'btn small', type: 'button', onclick: () => {
        asking.aside = true;
        syncComposer();
        input.focus();
      } }, 'Write to the agent instead'));
      input.placeholder = `${c.picked ? 'Write your own answer – or press Enter to send the chosen options …' : 'Write your answer …'}${held === undefined ? '' : ' Your message is in the box again after this.'}`;
      input.setAttribute('aria-label', 'Your answer');
      hint.textContent = 'Enter answers · Shift+Enter new line';
      return;
    }
    input.setAttribute('aria-label', 'Message');
    if (asking?.aside) {
      answering.style.display = '';
      set(answering, h('span', { class: 'muted' }, 'The agent waits for your answer.'), h('span', { class: 'grow' }), h('button', { class: 'btn small', type: 'button', onclick: () => {
        asking.aside = false;
        syncComposer();
        input.focus();
      } }, 'Answer the agent'));
    } else answering.style.display = 'none';
    if (input.placeholder.startsWith('Write your')) setMode();
    hint.textContent = data?.running ? 'What you write now waits – it is sent when the agent ends this turn' : '';
  }

  /** A git server asks for credentials before the branch is compared with it: typed here, kept in memory only. */
  let creds;
  function credentialsBar() {
    const c = data.credentials;
    // the session renders again while it waits (its log): what is typed stays
    const key = JSON.stringify(c);
    if (creds?.key === key) return creds.el;
    const ssh = c.kind === 'ssh';
    const user = ssh ? null : h('input', { type: 'text', value: c.user ?? '', 'aria-label': 'Git user name', placeholder: 'user name', autocomplete: 'off', spellcheck: 'false' });
    const pass = h('input', { type: 'password', 'aria-label': ssh ? 'SSH key passphrase' : 'Git password or token', placeholder: ssh ? 'passphrase of your SSH key' : 'password or access token', autocomplete: 'off' });
    const go = (skip) => act(null, () => call('sessions.credentials', skip ? { id, skip: true } : { id, user: user?.value.trim() ?? '', pass: pass.value }));
    pass.addEventListener('keydown', (e) => e.key === 'Enter' && go(false));
    const text = `${c.retry ? 'That did not work. ' : ''}${ssh ? `SSH asks for the passphrase of your key to reach ${c.host} (${c.remote}).` : `${c.host} asks for a user name and password – or an access token – to fetch ${c.remote}.`}`;
    window.queueMicrotask(() => (user && !user.value ? user : pass).focus());
    const el = h('div', { class: 'result wait creds', role: 'group', 'aria-label': 'Git credentials' },
      h('div', { class: 'ctext' }, h('span', { class: 'txt' }, text), h('span', { class: 'muted', style: 'font-size:12px' }, 'Kept in memory until Kurultay closes; never written to disk. Skip goes on without comparing the branch with the server.')),
      h('div', { class: 'cfields' }, user, pass, h('button', { class: 'btn small', onclick: () => go(true) }, 'Skip'), h('button', { class: 'btn small green', onclick: () => go(false) }, 'Fetch')));
    creds = { key, el };
    return el;
  }

  // (a merge request's fixes, and a Jira issue but for In project, are worked on in a work tree: the person's folder is as it was)
  const placeOf = () => (data?.tree ? 'in the work tree' : 'in your folder');
  /** the last turn whose changes are still in the folder can be discarded – when nothing is working */
  // (while a stopped turn is still compared with the folder, no earlier one goes: it would be counted as that turn's change)
  const comparing = () => !!data?.turns?.some((t) => t.result?.comparing);
  // (one that changed only files that cannot be put back is not in the way of those before it)
  const lastKept = (turns) => [...turns].reverse().find((t) => t.result?.applied && t.result.files?.some((f) => !f.unkept) && !t.result.discarded);
  const discardable = (t) => !opts.readOnly && !data.running && !comparing() && t === lastKept(data.turns);
  function resultBar(t) {
    const r = t.result;
    if (!r) return null;
    const files = r.files ?? [];
    const added = files.reduce((a, f) => a + f.added, 0);
    const removed = files.reduce((a, f) => a + f.removed, 0);
    const stat = `${files.length} file${files.length === 1 ? '' : 's'}, +${added} / −${removed} lines`;
    const place = placeOf();
    // (a diff that cannot be read says why – it did nothing)
    const viewDiff = h('button', { class: 'btn small', onclick: (e) => act(e.currentTarget, () => showDiff(undefined, undefined, t.id)) }, 'View diff');
    if (r.status === 'answered' || r.status === 'planned') return null;
    const canDiscard = discardable(t);
    const discard = canDiscard ? h('button', { class: 'btn small', title: 'Put the files back as they were before this task; files it made are removed', onclick: (e) => discardChanges(e.currentTarget, files) }, 'Discard') : null;
    const gone = r.applied ? files.filter((f) => f.unkept).map((f) => f.path) : [];
    const lost = gone.length ? h('div', { class: 'note', 'data-unkept': '', style: 'padding:4px 0 0', title: gone.slice(0, 40).join('\n') }, `Discard cannot put ${gone.length === files.length ? (gone.length === 1 ? 'it' : 'them') : plural(gone.length, 'file')} back (binary, or too large to keep): ${gone.slice(0, 4).join(', ')}${gone.length > 4 ? ' …' : ''}`) : null;
    if (r.discarded) {
      const kept = r.discarded.kept ?? [];
      const not = r.discarded.lost ?? [];
      return h('div', { class: 'result warn' }, h('span', { class: 'txt' }, `Discarded – ${plural(r.discarded.restored, 'file')} put back as ${r.discarded.restored === 1 ? 'it was' : 'they were'} before this task${kept.length ? `; ${kept.join(', ')} left as you changed ${kept.length === 1 ? 'it' : 'them'}` : ''}${not.length ? `; ${plural(not.length, 'file')} could not be put back (binary, or too large)` : ''}.`), viewDiff);
    }
    // stopped by Kurultay to give the agent a note: its work goes on in the next turn – not "no change"
    if (r.status === 'handed') return h('div', { class: 'result handed' }, h('span', { class: 'txt' }, `Stopped here to give the agent your note – it goes on with it in the next turn${files.length ? `; ${stat} changed ${place} until then` : ''}.`), files.length ? viewDiff : null);
    if (r.error) {
      const what = `${r.status === 'stopped' ? 'Stopped' : 'Failed'}: ${r.error}`;
      if (r.comparing) return h('div', { class: 'result warn', 'data-comparing': '' }, h('span', { class: 'txt' }, `${what} – what it changed ${place} is still being compared, and is shown here when it is known.`));
      return h('div', { class: `result ${r.status === 'stopped' ? 'warn' : 'fail'}` }, h('span', { class: 'txt' }, r.applied && files.length ? `${what} – ${stat} changed ${place} before that.` : what, lost), r.applied && files.length ? viewDiff : null, discard);
    }
    if (r.applied) return h('div', { class: 'result ok' }, icon('check', 'c-ok'), h('span', { class: 'txt' }, `Changed ${place}: ${stat}.${r.verify ? ` Build/tests: ${r.verify}.` : ''}`, lost), viewDiff, discard);
    if (files.length) return h('div', { class: 'result warn' }, h('span', { class: 'txt' }, `Not ${place} (${r.status}): ${stat}.${r.verify ? ` Build/tests: ${r.verify}.` : ''}`), viewDiff);
    // (it took steps, and had no word for them – what they changed is not known where the folder cannot be recorded)
    if (r.status === 'done') return t.answer ? null : h('div', { class: 'result warn' }, h('span', { class: 'txt' }, 'The agent ended without an answer.'));
    return h('div', { class: `result ${r.status === 'failed' ? 'fail' : 'warn'}` }, h('span', { class: 'txt' }, `No change (${r.status}).`));
  }

  /** Discard the changes of the last task; files changed since are named first, and kept unless asked otherwise. */
  async function discardChanges(btn, files) {
    const lost = files.filter((f) => f.unkept).length;
    const n = files.length - lost;
    if (!(await ask('Discard the changes of this task?', `${plural(n, 'file')} ${n === 1 ? 'is' : 'are'} put back as ${n === 1 ? 'it was' : 'they were'} before the task; files the task made are removed.${lost ? ` ${plural(lost, 'file')} cannot be put back: what was in ${lost === 1 ? 'it' : 'them'} is not kept (binary, or too large).` : ''}`, { ok: 'Discard', danger: true }))) return;
    await act(btn, async () => {
      let r = await call('sessions.discard', { id });
      if (!r.ok && r.changedSince?.length) {
        const all = await ask('You changed files after the task', h('div', {}, h('p', {}, 'These files are no longer as the task left them:'), h('pre', { class: 'mono', style: 'max-height:180px;overflow:auto' }, r.changedSince.join('\n')), h('p', {}, 'Keep them as they are and put back only the others – or put these back too (your edits in them are lost)?')), { ok: 'Put these back too', danger: true, cancel: 'Keep my edits' });
        r = await call('sessions.discard', { id, mode: all ? 'all' : 'keep' });
      }
      toast(r.kept?.length || r.lost?.length ? `Discarded: ${plural(r.restored.length, 'file')} put back${r.kept?.length ? `; ${plural(r.kept.length, 'file')} left as you changed ${r.kept.length === 1 ? 'it' : 'them'}` : ''}${r.lost?.length ? `; ${plural(r.lost.length, 'file')} could not be put back (binary, or too large)` : ''}.` : `Discarded: ${plural(r.restored?.length ?? 0, 'file')} put back as before the task.`);
      await refresh();
    });
  }

  /**
   * View diff: the changes file by file with the numbers of their lines. A + beside a line opens a
   * comment on it; the comments stay under their lines and go to the agent as one message
   * (Send … to the agent) – the next turn while it works.
   */
  /**
   * The changes in a window of their own: the session's last task's (comments on their lines go to the
   * agent), or – `given` – another diff to read only (a file of the Git panel against the last commit).
   * `focus`: the file shown first, { path, fresh: a new one git does not have }. `of`: the turn whose button it was.
   */
  async function showDiff(focus, given, of) {
    const [{ diff, live: sofar, turn: shown }, s0] = given ? [{ diff: given.diff, live: false }, { turns: [], diffComments: [] }] : await Promise.all([call('sessions.diff', { id, turn: of }), call('sessions.get', { id })]);
    const files = diffFiles(diff, given?.later);
    const turn = s0.turns.find((t) => t.id === shown);
    // (a file of the turn without lines in its diff is named, too, in its place)
    for (const [i, f] of (turn?.result?.files ?? []).entries()) {
      if (files.some((x) => x.path === f.path)) continue;
      const why = f.unkept ? 'binary, or too large to keep' : f.added || f.removed ? 'its lines were not kept' : '';
      files.splice(i, 0, { path: f.path, oldPath: f.path, lines: why ? [{ kind: 'note', text: `\\ Not shown: ${why}` }] : [], add: f.added, del: f.removed });
    }
    const gone = !sofar && !!turn && (turn.result?.discarded || !turn.result?.applied);
    // the comments are on what was changed last: an earlier turn's changes are to read, also while the next one works
    const old = !!turn && (turn.id !== s0.diffTurn || (!!of && s0.running));
    // while the agent works: what it changed so far, to read – comments when its turn is done; a given diff is to read
    const still = !!given || gone || !!sofar || old;
    let comments = turn && turn.id !== s0.diffTurn ? [] : s0.diffComments ?? [];
    let editing = null; // { path, line, side, code, draft }
    const key = (c) => `${c.path}\u0000${c.side}\u0000${c.line}`;
    const prev = document.activeElement;
    const close = () => {
      back.remove();
      near.disconnect();
      document.removeEventListener('keydown', esc, true);
      prev?.focus?.();
    };
    const esc = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      if (editing) { editing = null; paint(); } else close();
    };
    const body = h('div', { class: 'dvfiles' });
    const nav = h('nav', { 'aria-label': 'Files' });
    const foot = h('footer');
    /** the file that was jumped to: it stays at the top while others get their lines – until the person scrolls */
    let aim = null;
    const toAim = () => aim?.el.scrollIntoView({ block: 'start' });
    for (const on of ['wheel', 'pointerdown', 'keydown']) body.addEventListener(on, () => { aim = null; }, { capture: true, passive: true });
    /** a file from its first line on, and from the start of its lines: where another file was scrolled to sideways, a shorter one shows nothing */
    const showFile = (f) => {
      aim = f;
      drawFrom(files.indexOf(f));
      toAim();
      body.scrollLeft = 0;
    };
    // the file one clicked elsewhere. (Taken out of git and still there, it is in the diff twice: deleted, then new. One
    // that was moved is there under its new name.)
    const meant = focus && ((focus.fresh ? files.findLast((f) => f.path === focus.path) : files.find((f) => f.path === focus.path)) ?? files.find((f) => f.oldPath === focus.path));
    const save = (c, text) => act(null, async () => {
      const r = await call('sessions.diffComment', { id, path: c.path, line: c.line, side: c.side, code: c.code, text });
      comments = r.comments;
      editing = null;
      paint();
    });
    const lineEl = (f, l) => {
      if (l.kind === 'hunk' || l.kind === 'note') return h('div', { class: `dvl ${l.kind}` }, h('span'), h('span', { class: 'n' }), h('span', { class: 'n' }), h('span', { class: 'code' }, l.text));
      const side = l.kind === 'del' ? 'old' : 'new';
      const line = side === 'old' ? l.old : l.new;
      const here = comments.find((c) => c.path === f.path && c.side === side && c.line === line);
      const c = { path: f.path, line, side, code: l.text };
      const plus = still ? h('span') : h('button', { class: 'lc', type: 'button', 'aria-label': `Comment on ${side === 'old' ? 'removed ' : ''}line ${line} of ${f.path}`, onclick: () => { editing = { ...c, draft: here?.text ?? '' }; paint(); } }, '+');
      const row = h('div', { class: `dvl ${l.kind}${here ? ' hascomment' : ''}`, 'data-line': `${f.path}:${side}:${line}` }, plus, h('span', { class: 'n' }, l.old ?? ''), h('span', { class: 'n' }, l.new ?? ''), h('span', { class: 'code' }, `${l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' '}${l.text.slice(0, DIFF_LINE)}`, l.text.length > DIFF_LINE ? h('span', { class: 'dvcut' }, ` … ${(l.text.length - DIFF_LINE).toLocaleString('en-US')} more characters`) : null));
      const out = [row];
      if (editing && key(editing) === key(c)) {
        const ta = h('textarea', { class: 'inp', rows: '2', 'aria-label': `Comment on ${side === 'old' ? 'removed ' : ''}line ${line}`, placeholder: 'What should the agent change here?' });
        ta.value = editing.draft;
        ta.addEventListener('input', () => (editing.draft = ta.value));
        ta.addEventListener('keydown', (e) => {
          if (!isSendKey(e)) return;
          e.preventDefault();
          save(c, ta.value);
        });
        out.push(h('div', { class: 'dvc edit' }, h('span', { class: 'muted', style: 'font-size:12px' }, `Comment on ${side === 'old' ? 'removed ' : ''}line ${line} – goes to the agent`), ta,
          h('div', { class: 'pcbtns' }, h('button', { class: 'btn small', type: 'button', onclick: () => { editing = null; paint(); } }, 'Cancel'), h('button', { class: 'btn small primary', type: 'button', onclick: () => save(c, ta.value) }, here ? 'Save comment' : 'Add comment'))));
        window.queueMicrotask(() => { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); });
      } else if (here) {
        out.push(h('div', { class: 'dvc', 'data-comment': `${f.path}:${side}:${line}` }, h('b', {}, `You · ${side === 'old' ? 'removed ' : ''}line ${line}`), h('span', { class: 'txt' }, here.text),
          still ? null : h('button', { class: 'linkbtn', type: 'button', onclick: () => { editing = { ...c, draft: here.text }; paint(); } }, 'Edit'),
          h('button', { class: 'linkbtn', type: 'button', onclick: () => save(c, '') }, 'Delete')));
      }
      return out;
    };
    // ---- the lines, block by block
    /** each block's element → the block: { f, el, lines, drawn, marks } – `lines` is missing where the file was only named */
    const blocks = new Map();
    const near = new window.IntersectionObserver((seen) => {
      for (const x of seen) {
        const b = blocks.get(x.target);
        if (!b) continue;
        if (!b.lines) wanted[x.isIntersecting ? 'add' : 'delete'](b.f);
        else if (x.isIntersecting) draw(b);
      }
      toAim();
      void readWanted();
    }, { root: body, rootMargin: '1500px 0px' });
    /** what of the comments stands in a block: when that changes it is drawn anew, no other one */
    const marksOf = (b) => [editing, ...comments].filter((c) => c && c.path === b.f.path && b.lines.some((l) => (l.kind === 'del' ? c.side === 'old' && c.line === l.old : c.side === 'new' && c.line === l.new)));
    const drawNow = (b) => {
      b.marks = marksOf(b);
      set(b.el, b.lines.map((l) => lineEl(b.f, l)));
    };
    const draw = (b) => {
      if (b.drawn) return;
      b.drawn = true;
      near.unobserve(b.el);
      drawNow(b);
    };
    /** what fills the window from this file on, at once: the rest comes a moment later */
    const drawFrom = (i) => {
      let room = window.innerHeight / 17;
      for (const f of files.slice(i, i + 200)) {
        for (const b of f.blocks) {
          if (room <= 0) return;
          if (b.lines) draw(b);
          room -= b.lines?.length ?? 1;
        }
        room--;
      }
    };
    /** a file's blocks, as high as they will be */
    const lay = (f) => {
      const block = (props, lines, ...kids) => {
        const b = { f, el: h('div', props, ...kids), lines };
        blocks.set(b.el, b);
        near.observe(b.el);
        return b;
      };
      for (const b of f.blocks ?? []) {
        near.unobserve(b.el);
        blocks.delete(b.el);
      }
      f.blocks = [];
      if (f.later) f.blocks.push(block({ class: 'dvlater', style: `--rows:${Math.max(2, (f.later.added ?? 0) + (f.later.removed ?? 0))}` }, undefined, h('span', {}, 'Reading its changes …')));
      for (let i = 0; i < f.lines.length; i += DIFF_ROWS) {
        const lines = f.lines.slice(i, i + DIFF_ROWS);
        f.blocks.push(block({ class: 'dvblock', style: `--rows:${lines.length}` }, lines));
      }
      set(f.rows, f.blocks.map((b) => b.el));
    };
    // ---- the files that were only named: read once they come near, the nearest first
    const wanted = new Set();
    let reading = false;
    const readWanted = async () => {
      if (reading || !wanted.size) return;
      reading = true;
      const top = body.getBoundingClientRect().top;
      let some = [...wanted].map((f) => ({ f, far: Math.abs(f.el.getBoundingClientRect().top - top) })).sort((a, b) => a.far - b.far).slice(0, 20).map((x) => x.f);
      const got = await given.read(some.map(({ later: { path, from, fresh } }) => ({ path, from, fresh }))).then((r) => r.files, (e) => e);
      reading = false;
      if (!back.isConnected) return;
      // (the first of them only, when they are much together)
      if (Array.isArray(got)) some = some.slice(0, got.length);
      some.forEach((f, i) => {
        wanted.delete(f);
        const say = (...x) => set(f.blocks[0].el, h('span', {}, ...x));
        if (got instanceof Error) return void say(`Its changes could not be read: ${got.message} `, h('button', { class: 'linkbtn', type: 'button', onclick: () => { say('Reading its changes …'); wanted.add(f); void readWanted(); } }, 'Try again'));
        const all = parseDiff(got[i].diff);
        if (all.length) {
          const mine = all.filter((x) => x.path === f.path);
          f.lines = (mine.length ? mine : all).flatMap((x) => x.lines);
          // (only why it is not shown: how many lines it changes is what git said)
          const told = f.lines.length && f.lines.every((l) => l.kind === 'note');
          if (!told) delete f.later;
          diffCount(f);
          delete f.later;
          lay(f);
          if (f.blocks.length) draw(f.blocks[0]);
        } else {
          [f.add, f.del] = [0, 0];
          f.blocks[0].el.style.setProperty('--rows', '2');
          say('It has no change any more.');
        }
        set(f.sum, sums(f));
        tab(f);
      });
      wide(some);
      roomFor();
      told();
      toAim();
      // (now that these have their lines, others may no longer be near: that is seen first)
      window.requestAnimationFrame(() => setTimeout(() => void readWanted()));
    };
    /**
     * A box cannot be higher than 2^25 px of the screen (Chromium): the files beyond could not be come to. Before a very
     * large change is that high – at the largest text, on a fine screen – what is not drawn yet takes less room.
     */
    const roomFor = () => {
      const rows = files.reduce((a, f) => a + f.blocks.reduce((n, b) => n + Number(b.el.style.getPropertyValue('--rows')), 0), 0);
      lines.style.setProperty('--dvk', String(Math.min(1, 25e6 / (rows * 1.7 * DIFF_TEXT.max * Math.max(2, window.devicePixelRatio)))));
    };
    // ---- the longest lines of all, not seen: every file is as wide as they are, also before they are drawn
    let longest = [];
    let digits = 4;
    const ruler = h('div', { class: 'dvl dvruler', 'aria-hidden': 'true' });
    const wide = (of) => {
      for (const f of of) {
        for (const l of f.lines) {
          const n = diffColumns(l.text.slice(0, DIFF_LINE));
          if (longest.length === 3 && n <= longest[2].n) continue;
          longest = [...longest, { n, l }].sort((a, b) => b.n - a.n).slice(0, 3);
        }
        const last = f.lines.findLast((l) => l.new ?? l.old);
        digits = Math.max(digits, String(Math.max(last?.new ?? 0, last?.old ?? 0)).length);
      }
      set(ruler, h('span'), h('span'), h('span'), h('span', { class: 'code' }, longest.map((x) => h('div', { 'data-text': `+${x.l.text.slice(0, DIFF_LINE)}` }))));
      lines.style.setProperty('--dvn', String(Math.max(3.5, digits * 0.6 + 1)));
    };
    const sums = (f) => (f.add === undefined ? '…' : [h('span', { class: 'plus' }, `+${f.add}`), ' ', h('span', { class: 'minus' }, `−${f.del}`)]);
    /** a file's row in the list on the left: how many comments it has, else its lines */
    const tab = (f) => {
      const k = comments.filter((c) => c.path === f.path).length;
      f.tab.lastChild.replaceWith(k ? h('span', { class: 'ncount' }, `${k} ●`) : h('span', { class: 'mono' }, sums(f)));
      f.noted = k;
    };
    const total = h('span', { class: 'muted', style: 'font-size:12px' });
    const told = () => {
      const [add, del] = files.reduce(([a, d], f) => [a + (f.add ?? 0), d + (f.del ?? 0)], [0, 0]);
      total.textContent = `${plural(files.length, 'file')} · ${files.some((f) => f.add === undefined) ? 'at least ' : ''}+${add} −${del}`;
    };
    for (const f of files) {
      f.sum = h('span', {}, sums(f));
      f.rows = h('div');
      f.el = h('div', { class: 'dvfile', 'data-file': f.path }, h('div', { class: 'dvfh' }, h('span', {}, f.oldPath && f.oldPath !== f.path ? `${f.oldPath} → ${f.path}` : f.path), f.sum), f.rows);
      f.tab = h('button', { type: 'button', 'data-nav': f.path, title: f.path, onclick: () => showFile(f) }, h('span', {}, f.path.split('/').findLast(Boolean)), h('span'));
      tab(f);
      lay(f);
    }
    const lines = h('div', { class: 'dvlines' }, sofar ? h('div', { class: 'banner dvnote dvlive' }, 'The agent is still working: this is what it changed so far. Comments open when its turn is done.') : gone ? h('div', { class: 'banner warn dvnote dvgone' }, 'These changes were discarded – they are not in the folder; comments cannot be sent.') : old ? h('div', { class: 'banner dvnote dvold' }, 'This is what an earlier turn changed. Comments go on the changes of the last turn, once it is done.') : null,
      focus && !meant ? h('div', { class: 'banner dvnote dvnone' }, `There is nothing to show of ${focus.path}${given ? ': it is as it was at the last commit' : ''}.`) : null,
      ruler, files.length ? files.map((f) => f.el) : h('div', { class: 'empty' }, 'No changes.'));
    wide(files);
    roomFor();
    told();
    set(nav, files.map((f) => f.tab));
    set(body, lines);
    function paint() {
      const n = comments.length;
      const noted = new Set(comments.map((c) => c.path));
      for (const f of files) if (f.noted || noted.has(f.path)) tab(f);
      for (const b of blocks.values()) {
        if (!b.drawn) continue;
        const marks = marksOf(b);
        if (marks.length !== b.marks.length || marks.some((c, i) => c !== b.marks[i])) drawNow(b);
      }
      if (given) return void set(foot, h('span', { class: 'muted' }, given.note ?? ''));
      set(foot, h('span', { class: 'muted' }, n ? `${plural(n, 'comment')} on ${plural(noted.size, 'file')} – they go to the session's agent as one message, with the file and the line of each.${data?.running ? ' The agent works now: it reads them in its next turn.' : ''}` : still ? '' : 'Point at a line and press + to comment on it; the comments go to the agent together.'),
        h('span', { class: 'grow' }),
        n ? h('button', { class: 'btn small', type: 'button', onclick: (e) => act(e.currentTarget, async () => { await call('sessions.diffComments.clear', { id }); comments = []; paint(); }) }, 'Clear comments') : null,
        h('button', { class: 'btn small primary', type: 'button', disabled: !n || still, onclick: (e) => act(e.currentTarget, async () => {
          const r = await call('sessions.diffComments.send', { id });
          toast(r.queued ? `${plural(r.sent, 'comment')} – the agent reads them in its next turn.` : `${plural(r.sent, 'comment')} sent to the agent.`);
          close();
          await refresh();
        }) }, n ? `Send ${plural(n, 'comment')} to the agent` : 'Send to the agent'));
    }
    // the list of files on the left: folded away and back (kept for the next window, in this browser)
    const withNav = files.length > 1 || !!given?.files;
    const dvbody = h('div', { class: 'dvbody' }, withNav ? [nav, diffNavGrip(nav)] : null, body);
    let navShut = false;
    try {
      navShut = window.localStorage.getItem('kurultay.diffNav') === 'shut';
    } catch {
      /* per viewer only */
    }
    const navBtn = withNav ? h('button', { class: 'iconbtn ghost', type: 'button', 'aria-pressed': String(!navShut), title: 'Show or hide the list of files', 'aria-label': 'The list of files', onclick: (e) => {
      navShut = !navShut;
      dvbody.classList.toggle('nonav', navShut);
      e.currentTarget.setAttribute('aria-pressed', String(!navShut));
      try { window.localStorage.setItem('kurultay.diffNav', navShut ? 'shut' : 'open'); } catch { /* per viewer only */ }
    } }, icon('panelLeft')) : null;
    dvbody.classList.toggle('nonav', withNav && navShut);
    const box = h('div', { class: 'modal diffview', role: 'dialog', 'aria-label': given?.title ?? 'Changes' },
      h('header', {}, navBtn, h('b', {}, given?.title ?? 'Changes'), total, diffZoom(), h('button', { class: 'btn small', onclick: close }, 'Close')),
      dvbody, foot);
    diffSized(box);
    const back = h('div', { class: 'modal-back', onclick: (e) => e.target === back && close() }, box);
    paint();
    drawFrom(0);
    document.addEventListener('keydown', esc, true);
    document.body.append(back);
    if (meant) showFile(meant);
  }

  /** Every changed file of the Git panel against the last commit, in a window – at one file when it was clicked. */
  async function gitAllDiff(file) {
    const { project } = data;
    const { diff, later } = await call('git.diff', { project });
    const read = (files) => call('git.diff', { project, files });
    await showDiff(file && { path: file.path, fresh: file.untracked }, { diff, later, read, title: `Changes · ${data.name ?? ''}`.trim(), note: 'Against the last commit: what is staged and what is not, together; a new file as a whole.', files: true });
  }

  /** One commit of the Git panel's list in the same window: the files it changed on the left, their diff on the right. */
  async function gitCommitDiff(c) {
    const { project } = data;
    const r = await call('git.show', { project, sha: c.sha });
    const read = (files) => call('git.show', { project, sha: c.sha, files });
    await showDiff(undefined, { diff: r.diff, later: r.later, read, title: r.subject || c.subject, note: `${r.sha} · ${r.author} · ${r.at ? new Date(r.at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : ''} – what this commit changed against the one before it.`, files: true });
  }

  /** The branch's menu: Update project (pull) and New branch from it, then the branches – a click switches to one. */
  function branchMenu(anchor, st, busy) {
    document.querySelector('.gmenu')?.remove();
    const r = anchor.getBoundingClientRect();
    const list = h('div', { class: 'selitems', role: 'group', 'aria-label': 'Branches' }, h('div', { class: 'selnone' }, 'Reading the branches …'));
    const item = (label, sub, on, { disabled = false, current = false, role = 'menuitem' } = {}) => h('div', { class: 'selopt', role, tabindex: '-1', 'aria-disabled': disabled ? 'true' : undefined, 'aria-checked': role === 'menuitemradio' ? String(current) : undefined, title: sub || undefined, onclick: () => { if (disabled) return; close(); on(); } },
      h('span', { class: 'ck' }, current ? icon('check') : null), h('span', { class: 'sv' }, label));
    const pop = h('div', { class: 'selpop gmenu', role: 'menu', 'aria-label': 'Branch', style: `top:${r.bottom + 4}px;min-width:${Math.max(240, r.width)}px` },
      item('Update project', st.upstream ? `Fetch ${st.upstream} and bring ${st.branch} up to it (fast-forward only)` : 'the branch has no upstream', () => gitAct(null, 'git.pull'), { disabled: busy || !st.upstream }),
      item(`New branch from ${st.branch ?? 'here'} …`, 'A new branch from this one, switched to – the changes not committed go with it', () => { G.newBranch = ''; renderAside(); document.querySelector('.gitp input[aria-label="New branch name"]')?.focus(); }, { disabled: busy || G.newBranch !== null }),
      item('Force push …', 'Replace the server\'s branch with this one (git push --force-with-lease) – only when it is as last fetched', () => forcePush(st), { disabled: busy || !st.remotes.length || !!st.flow?.asks || !pushedTo(st) || (!!st.flow?.stay && !st.branch) }),
      h('div', { class: 'selgrp' }, 'Branches'),
      list);
    const close = () => {
      pop.remove();
      document.removeEventListener('pointerdown', away, true);
      document.removeEventListener('keydown', esc, true);
    };
    const away = (e) => { if (!pop.contains(e.target) && e.target !== anchor && !anchor.contains(e.target)) close(); };
    const esc = (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); anchor.focus(); } };
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', esc, true);
    document.body.append(pop);
    // (as wide as its longest name, which is there once the branches are read: moved in from the window's right edge)
    const fit = () => { pop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - pop.offsetWidth - 8))}px`; };
    fit();
    void call('git.branches', { project: data.project }).then((b) => {
      set(list, b.branches.length ? b.branches.map((name) => item(name, name === st.branch ? 'checked out now' : `Switch to ${name}`, () => (name === st.branch ? undefined : gitAct(null, 'git.checkout', { branch: name })), { disabled: busy && name !== st.branch, current: name === st.branch, role: 'menuitemradio' })) : h('div', { class: 'selnone' }, 'no branch'));
    }).catch((e) => set(list, h('div', { class: 'selnone' }, e.message))).then(fit);
  }

  /** the checked files – staged, nothing of them left unstaged – put back as in the last commit, asked first */
  async function gitDiscardAsk(btn, files) {
    const fresh = files.filter((f) => f.untracked || f.index === 'A');
    const sure = await ask(`Discard the changes of ${plural(files.length, 'file')}?`, [
      h('p', {}, 'Only the checked files: each is put back as it is in the last commit – what you changed in it is gone.'),
      h('ul', {}, files.slice(0, 12).map((f) => h('li', { class: 'mono' }, f.from ? `${f.from} → ${f.path}` : f.path)), files.length > 12 ? h('li', { class: 'muted' }, `and ${files.length - 12} more`) : null),
      fresh.length ? h('p', { class: 'muted' }, `${plural(fresh.length, 'new file')} the last commit does not have ${fresh.length === 1 ? 'is' : 'are'} deleted.`) : null,
    ], { ok: 'Discard', danger: true });
    if (sure) await gitAct(btn, 'git.discard', { paths: files.map((f) => f.path) });
  }

  /** the branch a push goes to */
  const pushedTo = (st) => st.flow?.stay ?? st.flow?.branch ?? st.branch;
  /** Force push: asked first – the server's branch is replaced by this one. */
  async function forcePush(st) {
    const b = pushedTo(st);
    // a small window: are you sure – Cancel is the one focused
    const sure = await ask('Are you sure?', h('p', {}, `Force push replaces ${st.upstream ?? `${b} on the server`} with your ${b}: commits only on the server are lost.`), { ok: 'Force push', danger: true, small: true });
    if (sure) await gitAct(null, 'git.push', { force: true });
  }

  /** Finish: the work of an issue is closed, with a comment on it */
  async function finishWork(btn, st) {
    const n = st.files.length;
    if (await ask(`Finish ${data.jira.key}?`, [h('p', {}, 'The work is closed here, with a comment on the issue that says where it is.'), n ? h('p', { class: 'muted' }, `${plural(n, 'file')} not committed ${n === 1 ? 'stays' : 'stay'} where ${n === 1 ? 'it is' : 'they are'}.`) : null], { ok: 'Finish', small: true })) await gitAct(btn, 'jira.finish', { key: data.jira.key });
  }

  /** the conversation the findings of a local review are worked on in: how many are left, and the way back to it */
  const localPart = () => (data?.local ? h('section', { 'data-local-review': '' },
    h('h2', { class: 'cap' }, 'LOCAL REVIEW'),
    h('div', { style: 'font-size:12.5px' }, h('a', { class: 'linkbtn', href: `#/review/local/${encodeURIComponent(data.local.root)}` }, 'Back to the review'),
      h('span', { class: 'muted' }, data.local.left ? ` · ${data.local.left} of ${plural(data.local.total, 'finding')} left` : ' · every finding is handled: once it is pushed, the review is done'))) : null);

  /** The Session card on the right: the context, the project, the todo list, the changes, the skills, the log. */
  function renderAside() {
    const turnsOf = data?.turns ?? [];
    const last = turnsOf[turnsOf.length - 1];
    const todos = last?.todos ?? [];
    // the changes of the last task that made some – none once they were discarded
    const changedTurn = [...turnsOf].reverse().find((t) => t.result?.files?.length);
    const changed = changedTurn?.result;
    const discarded = !!changed && !changed.applied;
    // (the turn that was stopped last is still compared: what is listed then is of an earlier one)
    const open = comparing();
    const files = changed && !discarded && !open ? changed.files : [];
    const earlier = discarded || open ? [...turnsOf].reverse().find((t) => (open || t !== changedTurn) && t.result?.applied && t.result.files?.length && !t.result.discarded) : undefined;
    const skills = [...new Set(turnsOf.flatMap((t) => t.result?.skills ?? []))];
    // (the turn at work counts too: its answers so far)
    const tokens = turnsOf.reduce((a, t) => a + (t.result?.tokens ?? t.spent?.tokens ?? 0), 0);
    const requests = turnsOf.reduce((a, t) => a + (t.result?.requests ?? t.spent?.requests ?? 0), 0);
    const ctx = turnsOf.slice(turnsOf.findLastIndex((t) => t.anew) + 1).findLast((t) => t.context)?.context;
    const pct = ctx ? Math.min(100, Math.round((ctx.used / ctx.window) * 100)) : 0;
    const k = (n) => (n >= 1000 ? `${Math.round(n / 1000)}K` : String(n));
    const p = (S.projects ?? []).find((x) => x.path === data?.project);
    const canDiscard = !!changed && !data.running && !open && changedTurn === lastKept(turnsOf);
    // beside the comments of a merge request being fixed: the Git panel alone
    if (opts.fix) return set(aside, h('div', { class: 'scard' }, barTop(h('h2', { class: 'cap' }, 'GIT')), gitPanel()));
    const tabs = id ? sideTabs() : null;
    if (id && sideTab === 'git') return set(aside, h('div', { class: 'scard' }, tabs, localPart(), gitPanel()));
    set(aside, h('div', { class: 'scard' }, tabs, localPart(),
      // what the screen around it shows first (a Jira issue: its description, notes, details)
      ...(extra?.() ?? []),
      h('section', { class: 'ctx' }, id ? null : h('b', { class: 'stitle' }, 'Session'),
        h('div', { class: 'srow' }, h('span', {}, 'Context'), h('span', { class: 'mono sval' }, ctx ? `${k(ctx.used)} / ${k(ctx.window)} · ${pct}%` : '–')),
        h('div', { class: 'meter', role: 'meter', 'aria-label': 'Context of the last request', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct) }, h('div', { style: `width:${pct}%;background:${usageColor(pct)}` })),
        h('span', { class: 'muted sfoot' }, tokens ? `${k(tokens)} tokens · ${plural(requests, 'request')}` : 'no requests yet')),
      h('section', {}, h('div', {}, h('b', { class: 'stitle' }, 'Project'), ' ', h('span', { class: 'sval', title: data?.project }, data?.name ?? '')),
        branchHere(p) ? h('div', { class: 'mono sval' }, branchHere(p)) : null,
        data?.agent ? h('div', { class: 'muted', title: 'The agent this session works with (Settings › Agent)' }, 'Agent: ', h('span', { class: 'sval' }, AGENT_TITLES[data.agent.id] ?? data.agent.id)) : null),
      !todos.length && last && stepsOf(last).length ? planSection(last) : todoSection(todos, last?.todoOwner),
      h('section', {}, h('h2', { class: 'cap' }, 'CHANGES'), files.length ? files.map((f) => h('div', { class: 'filerow' }, h('button', { class: 'fpath', type: 'button', title: `${f.path} – show its changes`, onclick: () => act(null, () => showDiff({ path: f.path }, undefined, changedTurn.id)) }, f.path), h('span', {}, h('span', { class: 'plus' }, `+${f.added}`), ' ', h('span', { class: 'minus' }, `−${f.removed}`)))) : [h('span', { class: 'dim', ...(open ? { 'data-comparing': '' } : {}) }, open ? 'what the stopped turn changed is still being compared …' : discarded ? (changed.discarded ? 'none – the last changes were discarded' : 'none – the last changes are not in the folder') : 'none yet'),
        // (what a turn before it changed is still in the folder: said, so that the folder is not taken for clean)
        earlier ? h('div', { class: 'dim', 'data-earlier': '' }, `Still ${placeOf()} from an earlier turn: ${plural(earlier.result.files.length, 'file')}`, earlier.result.files.map((f) => h('div', { class: 'filerow mono', title: f.path }, h('span', { class: 'fpath' }, f.path)))) : null],
        files.length ? h('div', { class: 'sbtns' }, h('button', { class: 'btn small', type: 'button', onclick: (e) => act(e.currentTarget, () => showDiff()) }, 'View diff'), canDiscard ? h('button', { class: 'btn small', type: 'button', title: 'Put the files back as they were before the last task; files it made are removed', onclick: (e) => discardChanges(e.currentTarget, files) }, 'Discard') : null) : null),
      h('section', {}, h('h2', { class: 'cap' }, 'SKILLS USED'), skills.length ? skills.map((x) => h('div', { class: 'mono sval' }, x)) : h('span', { class: 'dim' }, 'none')),
      // (a new session: New session on top of the sidebar; deleting one: its bin in the sidebar; the full log: under
      // each turn in the middle)
    ));
  }

  // ---------- the Git panel beside a session ----------

  let sideTab = (() => {
    try {
      return window.localStorage.getItem('kurultay.sideTab') === 'git' ? 'git' : 'session';
    } catch {
      return 'session';
    }
  })();
  /** what the panel shows: the last status, a message, credentials being asked, the commit message typed */
  const G = { status: null, loading: false, again: false, error: '', note: '', creds: null, message: '', branches: null, newBranch: null, wasRunning: false };
  const gitShown = () => !!opts.fix || sideTab === 'git';
  function sideTabs() {
    const tab = (k, label) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(sideTab === k), onclick: () => {
      sideTab = k;
      try { window.localStorage.setItem('kurultay.sideTab', k); } catch { /* per viewer only */ }
      if (k === 'git') void loadGit();
      renderAside();
    } }, label);
    return barTop(h('div', { class: 'stabs', role: 'tablist', 'aria-label': 'Session details' }, tab('session', 'Session'), tab('git', 'Git')));
  }
  /** whose work the Git panel is about: this conversation's, in its folder (a Jira issue's: that issue's) */
  const whose = () => ({ project: data.project, session: id, ...(data.jira?.key ? { issue: data.jira.key } : {}) });
  async function loadGit(quiet = false) {
    if (!data?.project) return;
    G.loading = true;
    const was = JSON.stringify([G.status, G.error]);
    try {
      G.status = await call('git.status', whose());
      // the message of the commits that answer a review, ready to change
      if (opts.fix && G.first === undefined) G.message = G.first = `fix: address the review comments of !${data.mr?.iid}`;
      // what an action said (a push the server refused) stays until the next action or a look asked for – the clock's
      // look every 3 s took it away again before it could be read
      if (!quiet || G.errorOf !== 'act') {
        G.error = '';
        G.errorOf = undefined;
      }
    } catch (e) {
      G.error = e.message || String(e);
      G.errorOf = 'look';
    } finally {
      G.loading = false;
      if (G.again) {
        G.again = false;
        void loadGit();
      }
      // a look that found nothing new draws nothing (the box being typed in, the button being pressed stay as they are)
      if (gitShown() && was !== JSON.stringify([G.status, G.error])) keepFocus(renderAside);
    }
  }
  /** draw the card again with the text box being typed in still focused, its caret where it was */
  function keepFocus(draw) {
    const a = document.activeElement;
    const label = aside.contains(a) && (a.tagName === 'TEXTAREA' || a.tagName === 'INPUT') ? a.getAttribute('aria-label') : null;
    const at = label ? [a.selectionStart, a.selectionEnd] : null;
    draw();
    if (!label) return;
    const b = aside.querySelector(`[aria-label="${label}"]`);
    if (!b) return;
    b.focus();
    try { b.setSelectionRange(at[0], at[1]); } catch { /* a box without a caret */ }
  }
  // the Git tab follows the folder by itself: its branch, its files – also what was done outside the app
  const gitClock = window.setInterval(() => {
    if (!aside.isConnected) return void (el.isConnected || window.clearInterval(gitClock));
    if (!gitShown() || document.hidden || G.loading || G.creds || document.querySelector('.gmenu, .modal-back')) return;
    void loadGit(true);
  }, 3000);
  /**
   * A button of the Git panel: the panel shows what came of it (and the status after). What the service asks first – on
   * which branch, what is written under the comments – is asked in a window, the same one from every button.
   */
  async function gitAct(btn, method, args = {}) {
    let out;
    await act(btn, async () => {
      G.note = '';
      try {
        const go = (more) => call(method, { ...whose(), ...more });
        let sent = args;
        let r = await go(sent);
        for (let q = r.ask, said = '', pick; q;) {
          pick = await branchWindow(q, said, pick);
          if (!pick) return;
          sent = { ...args, ...pick };
          try {
            r = await go(sent);
            q = r.ask;
            said = '';
          } catch (e) {
            // the name was refused, or the folder went to another branch meanwhile: said in the window, asked as it is now.
            // The branch is there and something else failed: said in the panel
            G.status = await call('git.status', whose());
            if (method !== 'git.where' && !G.status.flow?.asks) throw e;
            q = (await go(args)).ask;
            if (!q) throw e;
            said = e.message;
          }
        }
        if (r.answers) {
          const answers = await answersWindow(r.answers);
          if (!answers) return;
          sent = { ...sent, answers };
          r = await go(sent);
        }
        out = r;
        if (r.status) G.status = r.status;
        if (r.ok === false && r.auth) {
          // (asked again with what it was asked with: the branch, the answers, a force push)
          G.creds = { op: method, args: { ...sent, user: undefined, pass: undefined }, kind: r.auth, host: r.host, user: r.user ?? '' };
          G.error = r.error;
          G.errorOf = 'act';
        } else if (r.ok === false) {
          G.error = r.error;
          G.errorOf = 'act';
          G.creds = null;
        } else {
          G.error = '';
          G.creds = null;
          G.note = r.text ?? (method === 'git.commit' ? `Committed ${r.sha}.` : '');
          if (method === 'git.commit') G.message = G.first ?? '';
          if (method === 'git.branch') G.newBranch = null;
          // (the server opens it from a page of its own: no token here)
          if (r.open) void api.openExternal(r.open);
          if (r.closed) opts.onClosed?.(r.text);
        }
      } catch (e) {
        G.error = e.message || String(e);
        G.errorOf = 'act';
        throw e;
      } finally {
        renderAside();
      }
    }).catch(() => undefined);
    return out;
  }
  const ST = (f) => (f.conflict ? 'U' : f.untracked ? '?' : f.index !== '.' ? f.index : f.work);
  function gitPanel() {
    const st = G.status;
    const busy = !!data?.running;
    if (!st) {
      if (!G.loading && !G.error) void loadGit();
      return h('div', { class: 'gitp' }, h('span', { class: 'dim' }, G.error || 'Reading the repository …'));
    }
    if (!st.repo) return h('div', { class: 'gitp' }, h('span', { class: 'dim' }, `No git here: ${st.why}.`), h('div', { class: 'sbtns' }, h('button', { class: 'btn small', type: 'button', onclick: () => loadGit() }, 'Look again')));
    if (st.away) return awayPanel(st, busy);
    const staged = st.files.filter((f) => f.staged);
    const lock = busy ? 'A session works in this folder – wait until it is done.' : '';
    const fileRow = (f) => h('label', { class: 'gfile', title: f.from ? `${f.from} → ${f.path}` : f.path, 'data-path': f.path },
      h('input', { type: 'checkbox', checked: f.staged && !f.unstaged ? true : undefined, disabled: busy || f.conflict ? true : undefined, 'aria-label': `Stage ${f.path}`, onchange: (e) => gitAct(e.currentTarget, 'git.stage', { paths: [f.path], on: e.currentTarget.checked }) }),
      h('span', { class: `st ${ST(f) === '?' ? 'Q' : ST(f)}` }, ST(f)),
      h('button', { class: 'p', type: 'button', title: `${f.path} – show its changes`, onclick: (e) => { e.preventDefault(); void act(null, () => gitAllDiff(f)); } }, f.path),
      f.binary ? h('span', { class: 'dim' }, 'bin') : f.added !== undefined ? h('span', {}, h('span', { class: 'plus' }, `+${f.added}`), ' ', h('span', { class: 'minus' }, `−${f.removed}`)) : f.untracked ? h('span', { class: 'dim' }, 'new') : null);
    // what is typed is kept in G.creds: the card is drawn again under the person's hands (a look at the repository that
    // was on its way when the server asked) – an emptied password went out as none, and the server only asked again
    const credBox = G.creds ? (() => {
      const c = G.creds;
      const off = c.sending ? true : undefined;
      const user = G.creds.kind === 'ssh' ? null : h('input', { class: 'inp', type: 'text', value: G.creds.user ?? '', 'aria-label': 'Git user name', placeholder: 'user name', autocomplete: 'off', disabled: off });
      const pass = h('input', { class: 'inp', type: 'password', 'aria-label': G.creds.kind === 'ssh' ? 'SSH key passphrase' : 'Git password or token', placeholder: G.creds.kind === 'ssh' ? 'passphrase of your SSH key' : 'password or access token', autocomplete: 'off', disabled: off });
      pass.value = c.pass ?? '';
      user?.addEventListener('input', () => (c.user = user.value));
      pass.addEventListener('input', () => (c.pass = pass.value));
      // while it is sent the box is off, also when drawn again: what is typed then would go with the server's answer
      const go = async () => {
        c.sending = true;
        renderAside();
        await gitAct(null, c.op, { ...c.args, user: user ? (c.user ?? '').trim() : '', pass: c.pass ?? '' });
        // (no answer came – the request itself failed: the same box again, to send once more)
        if (G.creds !== c) return;
        c.sending = false;
        renderAside();
      };
      pass.addEventListener('keydown', (e) => e.key === 'Enter' && void go());
      return h('div', { class: 'gcreds', role: 'group', 'aria-label': 'Git credentials' }, h('span', { class: 'muted', style: 'font-size:12px' }, `${G.creds.host || 'The server'} asks for ${G.creds.kind === 'ssh' ? 'the passphrase of your SSH key' : 'a user name and password or token'} – kept in memory only.`), user, pass,
        h('div', { class: 'sbtns' }, h('button', { class: 'btn small', type: 'button', onclick: () => { G.creds = null; G.error = ''; renderAside(); } }, 'Cancel'), h('button', { class: 'btn small primary', type: 'button', disabled: off, onclick: () => void go() }, G.creds.op === 'git.pull' ? 'Pull' : G.creds.op === 'git.request' ? `Create ${requestWord()}` : 'Push')));
    })() : null;
    const msg = h('textarea', { class: 'inp', 'aria-label': 'Commit text', placeholder: 'fix: what changed', disabled: busy ? true : undefined });
    msg.value = G.message;
    msg.addEventListener('input', () => (G.message = msg.value));
    const newBranch = G.newBranch === null ? null : (() => {
      const name = h('input', { class: 'inp', type: 'text', 'aria-label': 'New branch name', placeholder: 'feature/ABC-12-what-it-does', autocomplete: 'off', spellcheck: 'false', value: G.newBranch });
      name.addEventListener('input', () => (G.newBranch = name.value));
      const go = (e) => gitAct(e.currentTarget, 'git.branch', { name: name.value });
      name.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(e); else if (e.key === 'Escape') { G.newBranch = null; renderAside(); } });
      return h('div', { class: 'gnewbranch', role: 'group', 'aria-label': 'New branch' },
        h('span', { class: 'muted', style: 'font-size:12px' }, `A new branch from ${st.branch ?? 'here'} – the changes not committed go with it.`), name,
        h('div', { class: 'sbtns' }, h('button', { class: 'btn small', type: 'button', onclick: () => { G.newBranch = null; renderAside(); } }, 'Cancel'), h('button', { class: 'btn small primary', type: 'button', disabled: busy ? true : undefined, onclick: go }, 'Create branch')));
    })();
    const flow = st.flow;
    // the work's branch, once it is known – else the one checked out now (a work tree has none before the first commit); its menu – Update project, New branch from it, then the branches to switch to
    // where it stands against its server: in its tooltip – nothing written beside or under it (Push says what is ahead)
    const against = st.upstream ? `↑${st.ahead} ↓${st.behind} ${st.upstream}` : st.empty ? 'no commit yet' : 'no upstream';
    const on = st.branch ?? flow?.stay ?? flow?.branch ?? flow?.at ?? (flow?.asks ? 'No branch yet' : `detached at ${st.detached ?? '?'}`);
    const branchBtn = data.mr ? h('span', { class: 'mono gbname', 'data-mr-branch': '' }, data.mr.branch)
      : h('button', { class: 'btn small gbranchbtn', type: 'button', 'aria-haspopup': 'menu', 'aria-label': `Branch: ${on}`, 'data-against': against, title: `${on} · ${against}${st.upstream ? ' (as last fetched)' : ''}\nUpdate the project, a new branch from this one, or another branch`, disabled: st.empty ? true : undefined, onclick: (e) => branchMenu(e.currentTarget, st, busy) },
        h('span', { class: 'mono gbname' }, on), h('span', { class: 'chev', 'aria-hidden': 'true' }, '▾'));
    const button = (b, method, cls = '') => (b ? h('button', { class: `btn small${cls}`, type: 'button', disabled: busy || !b.on ? true : undefined, title: busy ? lock : b.title, 'data-git-act': method, onclick: (e) => gitAct(e.currentTarget, method) }, b.text) : null);
    const work = gitExtra?.() ?? {};
    return h('div', { class: 'gitp', 'data-git': '' },
      h('section', {},
        h('div', { class: 'gbranch gbranchrow' }, branchBtn),
        branchLine(st, busy),
        st.behind && !st.ahead ? h('div', { class: 'gwarn' }, `${plural(st.behind, 'commit')} on the server you do not have`) : st.behind && st.ahead ? h('div', { class: 'gwarn' }, 'your branch and the server\'s have diverged – merge or rebase them yourself') : null,
        st.inProgress ? h('div', { class: 'gwarn' }, `a ${st.inProgress} is not finished`) : null,
        st.gone ? h('div', { class: 'gwarn' }, `${st.upstream} is not on the server any more – Push (under Commit) puts the branch there again`) : null,
        newBranch,
        lock ? h('div', { class: 'gwarn' }, lock) : null,
        G.error && !G.creds ? h('div', { class: 'gerr', role: 'alert' }, G.error) : null,
        G.note ? h('div', { class: 'muted', role: 'status', style: 'font-size:12px' }, G.note) : null,
        credBox),
      h('section', { class: 'gchanges' },
        h('div', { class: 'gbranch' }, h('h2', { class: 'cap' }, 'CHANGES', h('span', { class: 'tcount' }, ` · ${st.files.length}`)),
          h('span', { class: 'grow' }),
          st.files.some((f) => !f.staged || f.unstaged) && !busy ? h('button', { class: 'btn small', type: 'button', onclick: (e) => gitAct(e.currentTarget, 'git.stage', { paths: st.files.filter((f) => !f.conflict).map((f) => f.path), on: true }) }, 'Stage all') : null,
          // the checked files only (never all at once): put back as in the last commit
          st.files.length ? (() => {
            const picked = st.files.filter((f) => f.staged && !f.unstaged && !f.conflict);
            return h('button', { class: 'btn small danger', type: 'button', disabled: busy || !picked.length ? true : undefined, title: picked.length ? `Discard the changes of the ${plural(picked.length, 'checked file')} – asked first` : 'Check the files whose changes you want to discard', 'aria-label': picked.length ? `Discard ${plural(picked.length, 'checked file')}` : 'Discard the checked files', onclick: (e) => gitDiscardAsk(e.currentTarget, picked) }, 'Discard');
          })() : null,
          st.files.length ? h('button', { class: 'iconbtn ghost', type: 'button', title: 'The changes in a window: the files on the left, their diff on the right', 'aria-label': 'Open the changes in a window', onclick: () => act(null, () => gitAllDiff()) }, icon('maximize')) : null),
        // a box of its own height (the panel's room – not the number of files): more files than it holds scroll in it
        h('div', { class: 'gfiles', role: 'group', 'aria-label': 'Changed files' }, st.files.length ? st.files.map(fileRow) : h('span', { class: 'dim gclean' }, 'nothing to commit – the work tree is clean'))),
      h('section', {},
        h('h2', { class: 'cap' }, 'COMMIT'), msg,
        h('div', { class: 'sbtns' },
          h('button', { class: 'btn small', type: 'button', disabled: busy || !staged.length ? true : undefined, title: 'A model writes the message from what is staged', onclick: (e) => act(e.currentTarget, async () => { const r = await call('git.message', { project: data.project }); G.message = r.message; renderAside(); }) }, 'Write it with the agent'),
          h('button', { class: 'btn small primary', type: 'button', disabled: busy || !staged.length ? true : undefined, title: flow?.asks ? 'Commit what is staged – you are asked on which branch, once' : 'Commit what is staged (Push shares it)', onclick: (e) => gitAct(e.currentTarget, 'git.commit', { message: G.message }) }, staged.length ? `Commit ${plural(staged.length, 'file')}` : 'Commit')),
        h('div', { class: 'sbtns gpush' }, button(flow?.push, 'git.push'), button(flow?.create, 'git.request')),
        flow?.note ? h('div', { class: 'muted gnote', 'data-flow-note': '' }, flow.note) : null),
      gitWork(st, busy, work),
      commitList(st));
  }
  /** Under the branch: where the work goes – to change until it is there – and its merge request. */
  function branchLine(st, busy) {
    const f = st.flow;
    if (!f) return null;
    const line = (...x) => h('div', { class: 'muted gline', 'data-goes': '' }, ...x);
    const link = (mr) => h('button', { class: 'linkbtn', type: 'button', title: mr.url, onclick: () => api.openExternal(mr.url) }, mr.label);
    if (data.mr) return line('The branch of ', link({ label: `!${data.mr.iid}`, url: data.mr.webUrl }), ' · in a work tree, your folder stays as it is');
    const n = gitExtra?.().comments;
    const change = f.change && !busy ? [' · ', h('button', { class: 'linkbtn', type: 'button', title: 'Another branch for this work, or another one its merge request goes into – until it is on the server', onclick: (e) => gitAct(e.currentTarget, 'git.where') }, 'Change')] : [];
    if (f.mr) return line(link(f.mr), f.into ? ` into ${f.into}` : ' is open', n ? [' · ', h('a', { class: 'linkbtn', href: reviewOf(f.mr.url), title: 'Fix with AI in Review answers them' }, `${plural(n, 'comment')} to answer`)] : null);
    if (f.stay) return line(`Straight to ${f.stay}`, ...change);
    if (f.asks) return line(st.branch ? 'The first commit asks: a new branch, or this one' : 'You choose it at the first commit');
    if (f.branch) return line(f.into ? `Goes into ${f.into}` : 'Where does it go?', ...change);
    return null;
  }

  /** Under the buttons: where the work is (its folder), Finish – and what an issue's or a review's screen adds. */
  function gitWork(st, busy, { where, more, foot } = {}) {
    const f = st.flow?.finish;
    const finish = f ? h('button', { class: 'btn small', type: 'button', 'data-finish': '', disabled: busy || !f.on ? true : undefined, title: busy ? 'The agent is working – wait for it to finish, or stop it' : f.title, onclick: (e) => finishWork(e.currentTarget, st) }, f.text) : null;
    return where || finish || more ? h('section', { class: 'gwork' }, where || finish ? h('div', { class: 'sbtns' }, where, finish) : null, more ? h('div', { class: 'sbtns' }, more) : null, foot ? h('div', { class: 'muted gnote' }, foot) : null) : null;
  }

  function commitList(st) {
    return h('section', { class: 'gcommits' },
      h('div', { class: 'gbranch' }, h('h2', { class: 'cap' }, 'RECENT COMMITS'), h('span', { class: 'grow' }), h('button', { class: 'linkbtn', type: 'button', onclick: () => loadGit() }, 'Refresh')),
      // its name only (the id in its tooltip): a click shows what it changed, as a changed file does
      st.commits.length ? h('div', { class: 'gclist', role: 'list', 'aria-label': 'Recent commits' }, st.commits.map((c) => h('button', { class: 'gcommit', type: 'button', role: 'listitem', 'data-sha': c.sha, title: `${c.sha} · ${c.author} · ${c.at}\nShow what this commit changed`, onclick: () => act(null, () => gitCommitDiff(c)) }, h('span', { class: 'subj' }, c.subject), h('span', { class: 'dim when' }, since(c.at))))) : h('span', { class: 'dim' }, 'none yet'));
  }

  /**
   * A Jira issue done In project whose folder is on another branch now: the issue's branch and its commits. The folder's
   * changes, and commit and push, are of the other branch: not here.
   */
  function awayPanel(st, busy) {
    const against = st.upstream ? `↑${st.ahead} ↓${st.behind} ${st.upstream}` : 'no upstream';
    return h('div', { class: 'gitp', 'data-git': '', 'data-away': st.away.on },
      h('section', {},
        h('div', { class: 'gbranch' }, h('span', { class: 'mono gbname', 'data-issue-branch': '', title: st.away.lost ? st.branch : `${st.branch} · ${against}` }, st.branch)),
        h('div', { class: 'gwarn' }, st.away.lost ? `This branch of the issue is not in your folder any more; the folder is on ${st.away.on}.` : `Your folder is on ${st.away.on} now. What is not committed in it is shown beside its project, not here.`),
        G.error ? h('div', { class: 'gerr', role: 'alert' }, G.error) : null,
        st.away.lost ? null : h('div', { class: 'sbtns' }, h('button', { class: 'btn small', type: 'button', disabled: busy ? true : undefined, title: `Check out ${st.branch} in your folder (git refuses when a change of yours would be lost)`, onclick: (e) => gitAct(e.currentTarget, 'git.checkout', { branch: st.branch }) }, 'Switch the folder to it'))),
      gitWork(st, busy, gitExtra?.()),
      commitList(st));
  }

  /** The steps of the plan of the last turn in the Session card. */
  function planSection(t) {
    const steps = stepsOf(t);
    return h('section', { 'data-plan-steps': t.id },
      h('h2', { class: 'cap' }, 'PLAN', h('span', { class: 'tcount' }, ` · ${plural(steps.length, 'step')}`)),
      steps.map((st) => h('div', { class: 'todo' }, h('i'), h('span', {}, inlineEl(st.text)))));
  }

  /** What a running turn does now: its last step, and Stop. No turn runs, but Kurultay is at the issue's work itself: what it does. */
  const activityPart = partsOf();
  /** the turn (or the work) Stop was pressed for: seen at once, also when the core answers late */
  let stopped;
  const nowAt = () => (data.running ? data.turns.at(-1)?.id : data.doing);
  function activityRow() {
    const last = data.running ? data.turns.at(-1)?.log?.stages.findLast((x) => x.lines.length)?.lines.at(-1) : undefined;
    const stopping = !!data.stopping || (!!stopped && stopped === nowAt());
    const waits = !stopping && (data.ask || data.question || (data.stuck && data.stuck.tryingMs === undefined) || data.credentials);
    // one row while the turn works: only its words are written anew (Stop drawn anew under the pointer loses the click)
    const row = activityPart('row', '', () => h('div', { class: 'activity', role: 'status', 'aria-label': 'What the agent does now' },
      icon('clock', 'spin'),
      h('span', { 'data-now': '' }),
      // how long the turn works (the clock of the screen keeps it going)
      h('span', { class: 'muted atime', 'data-turn-time': '' }),
      h('button', { class: 'btn small', type: 'button', 'data-stop': '', onclick: () => void stopTurn() }, 'Stop')));
    row.querySelector('[data-stop]').disabled = stopping;
    const now = row.querySelector('[data-now]');
    const sig = stopping ? 'stops' : waits ? 'waits' : `at ${last?.what ?? data.doing ?? ''}`;
    if (now.dataset.now !== sig) {
      now.dataset.now = sig;
      // what it does now: the last step of the box (said to a screen reader); waiting for you: said
      now.className = stopping || waits || !data.running ? 'txt' : 'txt sr';
      set(now, stopping ? STOPPING : waits ? 'Waiting for your answer' : last ? [...stepText(capital(last.what)), ' …'] : data.running ? 'Starting …' : `${data.doing} …`);
    }
    setText(row.querySelector('[data-turn-time]'), turnTime());
    return row;
  }
  async function stopTurn() {
    stopped = nowAt();
    renderTurns();
    // (it had ended already, or it could not be stopped: Stop is there again)
    const r = await call('sessions.stop', { id }).catch((e) => void toast(e.message || String(e), true));
    if (!r?.ok) stopped = undefined;
    await refresh();
    // (from here on the core says it: what runs now can be the next work already, of the same name)
    if (stopped) {
      stopped = undefined;
      renderTurns();
    }
  }

  const clock = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '');

  /** the steps of a plan in a turn's answer – a turn that changed nothing, with a numbered list that is a plan (the message asked for one, or the answer says so) */
  const stepsOf = (t) => (t.answer && t.mode !== 'question' && !(t.result?.applied && t.result.files?.length) ? planSteps(t.answer, t.mode === 'plan' || asksPlan(wordsOf(t.text))) : []);
  /**
   * A plan in a turn's answer as a card: its steps. It has no buttons: what should change in it, and when to do it,
   * is written in the message box – the conversation goes on.
   */
  function planCard(t, steps) {
    const body = renderAnswer(t.answer);
    for (const st of steps) body.querySelector(`li[data-b="${st.block}"][data-i="${st.item}"]`)?.classList.add('pstep');
    return h('section', { class: 'plancard', 'aria-label': 'The agent\'s plan', 'data-plan': t.id },
      h('div', { class: 'phead' }, h('b', {}, 'Plan'), h('span', { class: 'muted' }, plural(steps.length, 'step'))),
      body);
  }

  function renderTurns() {
    if (!id) {
      if (fixedProject) {
        set(turns, h('div', { class: 'welcome' }, h('h2', {}, fixedProject.name), h('div', { class: 'more mono' }, fixedProject.path), h('div', { class: 'ask' }, 'What should Kurultay do?'), h('div', { class: 'more' }, `${fixedProject.sessions.length ? `${fixedProject.sessions.length} session${fixedProject.sessions.length === 1 ? '' : 's'} in the panel` : 'No session yet'} · ask, ask for a plan, or say what to change – Kurultay reads from your message what to do.`)));
        return;
      }
      set(turns, h('div', { class: 'welcome' }, h('h2', {}, 'Welcome to ', h('span', { class: 'brandtext' }, 'Kurultay')), h('div', { class: 'ask' }, 'What should Kurultay do?'), h('div', { class: 'more' }, 'Pick the project in the box and write: a question, a plan you want, or what to change. The conversation goes on from message to message – say \u201cdo it\u201d after a plan. Changes go into your folder; Discard puts them back.'), S.projects?.length ? null : h('button', { class: 'btn primary', onclick: (e) => act(e.currentTarget, async () => { const p = await openFolder(); if (p) { projectArg = p; fillProjects(); } }) }, 'Open a project folder')));
      return;
    }
    const place = holdPlace();
    const nodes = data.turns.map((t, i) => {
      const live = data.running && i === data.turns.length - 1;
      let v = views.get(t.id);
      if (!v) {
        v = { el: h('div', { class: 'turn', 'data-turn': t.id }), part: partsOf(), wl: flowLog({ viewDiff: () => showDiff(undefined, undefined, t.id) }) };
        views.set(t.id, v);
      }
      if (v.log !== t.log) v.wl.update((v.log = t.log));
      v.wl.setLive(live && t.mode !== 'question' ? activityRow() : null);
      // a turn: its steps as they come, then the agent's reply (an answer, a plan, a report) and what changed.
      // A question of an earlier version (Ask) has no steps: only its answer
      const q = t.mode === 'question';
      const plannable = !(t.result?.applied && t.result.files?.length);
      const label = t.model ? modelLabel(t.model) : '';
      const reply = t.answer ? v.part('answer', `${plannable} ${t.answer}`, () => (stepsOf(t).length ? planCard(t, stepsOf(t)) : renderAnswer(t.answer)))
        : live && streamed(t) ? streamInto(streamSlot(v, t), streamed(t))
          : q && live ? v.part('reading', '', () => h('div', { class: 'reading' }, mark('running', 'reading'), 'Reading the project …'))
            : q && t.result?.error ? v.part('error', t.result.error, () => h('div', { class: 'banner fail' }, t.result.error)) : null;
      // the message; the steps with each edit where it happened (one flow); the reply; what waits for an answer, at the bottom; what it does now; what changed; the model and the time
      return setInPlace(v.el,
        // (beside the comments in Review: what was handed to the agent is folded – it is the list above)
        v.part('text', t.text, () => (opts.fix && (t.weigh || /^# What I chose\n/.test(t.text)) ? h('details', { class: 'bubble md handed' }, h('summary', {}, t.weigh ? 'Weigh the comments' : 'Do what I chose'), markdownEl(t.text, 'md')) : saidEl(asWritten(t.text), 'bubble md'))),
        t.unseen ? v.part('unseen', JSON.stringify([t.unseen, modelLabel(t.unseen.model)]), () => h('div', { class: 'fwarn unseen', role: 'status' }, unseenText(t))) : null,
        // (what Kurultay did itself – a fix of the local review applied – has no steps)
        q || t.told ? null : v.wl.el,
        reply,
        live && data.question ? v.part('question', JSON.stringify(data.question), questionBar) : null, live && data.stuck ? stuckBar(data.stuck) : null, live && data.credentials ? credentialsBar() : null, live && data.ask ? askBar() : null,
        live && q ? activityRow() : null,
        q || !t.result ? null : v.part('result', JSON.stringify([t.result, data.running, discardable(t)]), () => resultBar(t)),
        v.part('meta', `${t.model} ${label} ${t.at}`, () => h('div', { class: 'meta' }, t.model ? h('span', { class: 'mode', title: label !== t.model ? `the model the agent worked on: ${t.model}` : 'the model the agent worked on' }, label) : null, t.model ? h('span', { 'aria-hidden': 'true' }, '·') : null, h('span', { title: t.at }, clock(t.at)))));
    });
    if (stopped && stopped !== nowAt()) stopped = undefined;
    if (!data.running && data.doing) nodes.push(activityRow());
    // what the person wrote while the turn runs: under it, as written, until the next turn takes it
    if (data.pending?.length) nodes.push(pendingPart('pending', JSON.stringify([data.pending, !data.running]), () => h('div', { class: 'pending', 'data-pending': '', 'aria-label': 'Waiting to be sent' },
      ...data.pending.map((p) => saidEl(p, 'bubble md')),
      h('div', { class: 'pwait', title: data.running ? 'Sent when the agent ends this turn' : `Sent when ${data.tree ? 'its work tree' : 'your folder'} is ready` }, 'Waiting'))));
    // (only what is new is put in: the conversation keeps its place, a text marked in it, and a scroll under way)
    setInPlace(turns, nodes);
    for (const t of data.turns) views.get(t.id)?.wl.stick();
    place();
  }
  /** the place of the running turn's answer as it comes */
  const streamSlot = (v, t) => v.part('slot', '', () => h('div', { 'data-stream-slot': t.id }));

  // the answer of the running turn as it comes: kept per turn, so that a read of the session that began before the
  // last piece came does not take it back
  const streams = new Map();
  function streamed(t) {
    const had = streams.get(t.id) ?? '';
    const now = data?.streaming ?? '';
    const text = now.length >= had.length || !had.startsWith(now) ? now : had;
    if (text) streams.set(t.id, text);
    return text;
  }
  /** a new piece of the running turn's answer: only its place under the turn is drawn again */
  const stream = oneAtATime(async () => {
    if (!id || !data?.running || !el.isConnected) return;
    const r = await call('sessions.stream', { id }).catch(() => undefined);
    const t = data?.turns.at(-1);
    if (!r?.turn || !data?.running || !t || t.id !== r.turn || t.answer) return;
    data.streaming = r.text;
    const text = streamed(t);
    const v = views.get(t.id);
    if (!v || !text) return;
    const slot = streamSlot(v, t);
    // the first piece: in the reply's place – after the steps (instead of "Reading the project …" of a question)
    if (slot.parentElement !== v.el) return renderTurns();
    const place = holdPlace();
    streamInto(slot, text);
    place();
  });

  /** what the running turn's log said last: which log, up to where it was read, its steps by their numbers */
  let logAt;
  /**
   * The running turn went on: only that turn is read, and of its log only what is new. False: it is not the turn shown
   * here (it ended, another one began) – the whole session is read.
   */
  async function readLive() {
    const t = data?.turns.at(-1);
    if (!data?.running || !t) return false;
    const have = logAt?.turn === t.id ? logAt : undefined;
    const { count, turn, log, ...head } = await call('sessions.live', { id, ...(have ? { log: have.uid, rev: have.rev } : {}) });
    if (!turn || count !== data.turns.length || turn.id !== data.turns.at(-1).id) return false;
    const known = have?.uid === log.uid ? have.steps : new Map();
    for (const [n, step] of log.steps) known.set(n, step);
    logAt = { turn: turn.id, uid: log.uid, rev: log.rev, steps: known };
    const now = { kind: log.kind, startedAt: log.startedAt, stages: log.stages.map(({ ids, ...st }) => ({ ...st, lines: ids.map((n) => known.get(n)) })) };
    // (steps the log no longer has are let go)
    const kept = new Set(log.stages.flatMap((st) => st.ids));
    for (const n of known.keys()) if (!kept.has(n)) known.delete(n);
    data = { ...head, turns: [...data.turns.slice(0, -1), { ...turn, log: sameSteps(t.log, now) }] };
    return true;
  }
  async function readAll() {
    const was = new Map((data?.turns ?? []).map((t) => [t.id, t.log]));
    data = await call('sessions.get', { id });
    // a merge request's comments are worked on in Review, wherever it was opened from
    if (data.mr && !opts.fix) return void window.location.replace(`#/review/${encodeURIComponent(data.mr.id)}`);
    for (const t of data.turns) t.log = sameSteps(was.get(t.id), t.log);
  }

  /** what the right card shows of the running turn: drawn again only when that changed (its lists keep their scroll) */
  let asideSig = '';
  const cardSig = () => {
    const t = data?.turns.at(-1);
    return JSON.stringify([t?.id, t?.todos, t?.todoOwner, t?.context, t?.spent, t?.result, t?.answer, data?.agent]);
  };

  let whole = true;
  const read = oneAtATime(async () => {
    // a screen that was left: nothing to draw
    if (data && !el.isConnected) return;
    const all = whole;
    whole = false;
    let live = false;
    try {
      live = !all && (await readLive());
      if (!live) await readAll();
    } catch (e) {
      set(turns, h('div', { class: 'empty' }, e.message));
      return;
    }
    if (live) {
      paintPill();
      renderTurns();
      syncComposer();
      if (!gitShown() && cardSig() !== asideSig) keepFocus(renderAside);
      asideSig = cardSig();
      return;
    }
    titleEl.textContent = data.title;
    // a turn ended: the Git panel reads the repository again (the agent changed files) – what it showed stays until the
    // new look comes (a look under way began before the end: one more after it)
    if (G.wasRunning && !data.running && gitShown()) {
      if (G.loading) G.again = true;
      else void loadGit();
    }
    G.wasRunning = !!data.running;
    paintChip();
    paintPill();
    chosen = data.model ?? '';
    showChoice();
    files.look();
    if (data.agent?.id) agentChosen = data.agent.id;
    showAgent();
    void fit.look();
    renderTurns();
    syncComposer();
    renderAside();
    asideSig = cardSig();
    lockForTest();
    // (a screen opened anew: also what came back into the box of the one before, and was not sent)
    if (data.unsent || (data.boxed && !boxRead)) void takeBack(!boxRead);
    boxRead = true;
  });
  /** `live`: only the running turn went on */
  async function refresh(live = false) {
    if (!id) {
      fillProjects();
      renderTurns();
      renderAside();
      lockForTest();
      return;
    }
    if (!live) whole = true;
    await read();
  }
  /** the branch the session is on: its project's – a Jira issue's own (its screen says it: setExtras), a merge request's */
  function branchHere(p) {
    return data?.jira?.key ? workBranch : (data?.mr?.branch ?? p?.branch);
  }
  function paintChip() {
    const branch = branchHere((S.projects ?? []).find((x) => x.path === data.project));
    projChip.textContent = `${data.name}${branch ? ` · ${branch}` : ''}`;
    projChip.title = data.project;
  }
  /** the turn was stopped before what waited was sent: it comes back into the box, before what is written there now */
  let taking = false;
  let boxRead = false;
  /** … and Kurultay keeps it until it is sent, or taken out of the box: it is told what the box holds of it */
  let kept = false;
  /** … and put aside, with its files, while the box is for an answer to the agent */
  let held;
  let typedAt = 0;
  function setAside(answers) {
    if (answers && kept && !held && files.text(input.value) && Date.now() - typedAt > 1500) {
      held = { words: input.value, files: files.takeOut() };
      input.value = '';
    } else if (!answers && held) {
      input.value = [held.words, input.value.trim()].filter(Boolean).join('\n\n');
      files.putIn(held.files);
      held = undefined;
      // (the message as a whole, for the next question)
      typedAt = 0;
      input.dispatchEvent(new window.Event('input'));
    }
  }
  let telling;
  const tellBox = () => {
    window.clearTimeout(telling);
    if (!kept) return;
    const text = held ? files.text(held.words, held.files) : files.text(input.value);
    kept = !!text;
    void call('sessions.box', { id, text }).catch(() => undefined);
  };
  // (a moment after the last key: another screen may be opened, or the app closed, from here)
  input.addEventListener('input', (e) => {
    if (e.isTrusted) typedAt = Date.now();
    boxChanged();
  });
  function boxChanged() {
    window.clearTimeout(telling);
    if (kept) telling = window.setTimeout(tellBox, input.value.trim() ? 400 : 0);
  }
  // … at once when this one is left: the next one may be of the same session, and reads it
  window.addEventListener('screenleave', tellBox, { once: true });
  async function takeBack(all) {
    if (taking) return;
    taking = true;
    try {
      const r = await call('sessions.takeUnsent', { id, all }).catch(() => undefined);
      if (r?.text && el.isConnected) await putBack(r.text);
    } finally {
      taking = false;
    }
  }
  async function putBack(text) {
    const its = await files.of(text);
    // (another screen meanwhile: Kurultay has it still)
    if (!el.isConnected) return;
    kept = true;
    const words = wordsOf(text);
    if (composer.classList.contains('answering')) held = { words: [words, held?.words].filter(Boolean).join('\n\n'), files: [...its, ...(held?.files ?? [])] };
    else {
      input.value = [words, input.value.trim()].filter(Boolean).join('\n\n');
      files.putIn(its);
    }
    input.dispatchEvent(new window.Event('input'));
    input.focus();
  }
  /** how long the running turn works ('' when none, or when it waits for an answer) */
  function turnTime() {
    const since = data?.running && !data.question && !data.ask ? data.turns.at(-1)?.at : undefined;
    if (!since) return '';
    return forSeconds(since);
  }
  /** the time of the running turn, beside what it does (the head shows no state: the conversation does) */
  function paintPill() {
    if (!data) return;
    const t = el.querySelector?.('.activity [data-turn-time]');
    if (t) t.textContent = turnTime();
  }
  const ticker = window.setInterval(() => {
    if (!el.isConnected) return window.clearInterval(ticker);
    if (data?.running) paintPill();
  }, 1000);

  void refresh();
  return {
    el,
    // its card (the context, the changes, Git): a Jira issue's screen shows it beside the issue
    aside,
    /** `session`: sections on top of the Session tab (a Jira issue's own), drawn again with the card */
    /** `git`: what its Git panel adds – { where: the folder's buttons, more: others, foot: a line, comments: how many wait on its merge request }; `gitSig`: what that depends on */
    setExtras: (session, git, branch, gitSig) => {
      const same = gitShown() && !!aside.querySelector('[data-git]') && gitSig === extrasSig && branch === workBranch;
      extra = session;
      gitExtra = git;
      workBranch = branch;
      extrasSig = gitSig;
      if (data) paintChip();
      // (a button drawn anew under the pointer loses the click: the Git panel stays while its own part is the same)
      if (!same) keepFocus(renderAside);
    },
    refresh: (topic, cid, live) => {
      if (topic === 'usage' && picker && document.querySelector('.picker')) return picker();
      if (topic === 'usage' || topic === 'status') showChoice();
      if (topic === 'status') files.look();
      if (topic === 'session' && cid === id) return refresh(live);
      // the local review worked on here: a finding handled, or the review done
      if (topic === 'local-review' && data?.local && cid === data.local.root) return refresh();
      if (topic === 'stream' && cid === id) return stream();
      if (topic === 'projects' && !id) fillProjects();
      // the list is kept: a later look at it (after the turn's own refresh) must not see the analysis still running
      // (and a commit may have put the folder on another branch)
      if (topic === 'projects') void call('projects.list').then((p) => { S.projects = p; firstProject(); lockForTest(); if (data) paintChip(); }).catch(() => undefined);
    },
    // a model test began or ended: the box and the Implement button follow
    status: () => {
      files.look();
      firstProject();
      if (wasTesting === testingNow()) return;
      wasTesting = testingNow();
      return refresh();
    },
    focus: () => input.focus(),
    // the project of this screen: the session's, or the one picked for a new session
    project: () => data?.project || projSelect?.value || projectArg || undefined,
  };
}

// ---------- the agent of one run ----------

let agentsCache;
/** the bundled agents and what each one does (Settings › Agents); read again after the settings are saved */
function agentsList() {
  agentsCache ??= call('agents.list').then((r) => r.agents).catch(() => {
    agentsCache = undefined;
    return [];
  });
  return agentsCache;
}

/**
 * One line where an agent and its model are chosen for a session or a review (`chosen`: which): the model's context
 * window is too small for that agent, or only just large enough. `look`: another one was chosen.
 */
function windowLine(work, chosen) {
  const el = h('div', { class: 'wwarn', role: 'status', 'data-window': '' });
  let asked = 0;
  const look = async () => {
    const mine = ++asked;
    const says = await call('agents.window', { work, ...chosen() }).catch(() => ({}));
    if (mine === asked && el.textContent !== (says.text ?? '')) el.textContent = says.text ?? '';
  };
  return { el, look };
}

/** the agent of one Jira run or review: the one of the settings, unless another is picked here (kept in `state.value`) */
function agentPicker(kind, state, changed) {
  const sel = h('select', { class: 'inp agentpick', 'aria-label': kind === 'jira' ? 'Agent for this issue' : 'Agent for this review', title: 'The agent of this one run – Settings › Agents sets the usual one' });
  void agentsList().then((list) => set(sel, ...list.filter((a) => a.installed).map((a) => h('option', { value: a.id, selected: state.value ? state.value === a.id : a.uses.includes(kind) }, a.title))));
  sel.addEventListener('change', () => { state.value = sel.value; changed?.(); });
  return sel;
}

/** the role said beside a model: primary (and a helper model) – not "backup": every other model is one */
function roleWord(role) {
  return role === 'backup' ? '' : role ?? '';
}

/** the works a model works for now (the Jira work first) */
function worksOn(m) {
  const jira = m.jira ? [`Jira ${m.jira}`] : [];
  return [...jira, ...(m.works ?? []).filter((w) => !jira.includes(w))];
}

/**
 * The model of one review: Auto (the best free one) or a model by name. A model that works for other
 * work now (the Jira work, a session, another review) says so – chosen, it is shared with them.
 */
/** a review went on with another model (its own did not answer): the next one starts with it, unless one is chosen here since */
function keepModel(state, review) {
  if (!review?.movedTo || state.movedAt === review.startedAt) return;
  state.movedAt = review.startedAt;
  state.model = review.movedTo;
}
function modelPicker(state, changed) {
  const sel = h('select', { class: 'inp modelpick', 'aria-label': 'Model for this review', title: 'The model of this one review – Auto takes the best free one; a model chosen here is shared with the works on it' }, h('option', { value: '' }, 'Auto model'));
  void call('models.list').then((d) => set(sel,
    h('option', { value: '', selected: !state.model }, `Auto model${d.best ? ` (${d.best})` : ''}`),
    ...d.models.map((m) => {
      const by = worksOn(m);
      return h('option', { value: m.name, selected: state.model === m.name }, by.length ? `${m.name} – also works for ${by.join(', ')}` : m.name);
    }))).catch(() => undefined);
  sel.addEventListener('change', () => { state.model = sel.value; changed?.(); });
  return sel;
}

// ---------- Jira ----------

/**
 * The model of a Jira issue, beside its Run (Auto and Manual alike): Auto – the best free one – unless the settings
 * name one for the Jira work or one is chosen here. Kept for the issue as soon as it is chosen.
 */
function issueModelPicker(key, d) {
  const auto = (best) => `Auto model${best ? ` (${best})` : ''}`;
  let now = d.model;
  const sel = h('select', { class: 'inp modelpick', 'aria-label': 'Model for this issue', title: 'The model that works on this issue, Auto or Manual. It is kept for the issue: Resume, Retry and the queue go on with it. In a Manual conversation it can be changed at any time (Model under the message box).' }, h('option', { value: now }, now && now !== 'auto' ? modelLabel(now) : auto()));
  void call('models.list').then((l) => {
    const known = l.models.some((m) => m.name === now);
    set(sel,
      d.settingsModel ? h('option', { value: '' }, `${modelLabel(d.settingsModel)} (as in Settings)`) : null,
      h('option', { value: d.settingsModel ? 'auto' : '' }, auto(l.best && modelLabel(l.best))),
      l.models.map((m) => {
        const by = worksOn(m).filter((w) => w !== `Jira ${key}`);
        const says = [m.nativeTools === false ? 'no native tool calls: an agent cannot work on it' : '', by.length ? `also works for ${by.join(', ')}` : ''].filter(Boolean).join(' · ');
        return h('option', { value: m.name }, `${modelLabel(m.name)}${says ? ` – ${says}` : ''}`);
      }),
      // chosen before, and gone from the settings since: shown as it is, the work says it cannot be used
      now && now !== 'auto' && !known ? h('option', { value: now }, `${now} – not in Settings › Models any more`) : null);
    // Auto chosen while the settings named a model that they do not name any more: it is the first line
    sel.value = now === 'auto' && !d.settingsModel ? '' : now;
  }).catch(() => undefined);
  sel.addEventListener('change', () => act(null, async () => {
    try {
      await call('jira.setModel', { key, model: sel.value });
      now = sel.value;
    } catch (e) {
      sel.value = now;
      throw e;
    }
  }));
  return sel;
}

function jiraAction(row, after, agentOf) {
  // Manual with its conversation: it goes on by writing in it – no Stop, Pause, Resume or Retry of its own (its
  // merge request can still be opened); Auto keeps them all
  const atMr = row.state === 'mr' || row.state === 'merged';
  if (row.mode === 'manual' && row.conv && !atMr) return null;
  // Manual (running with you, or your turn) before it has a conversation: Stop; Auto: Pause
  const manual = row.mode === 'manual' && (row.state === 'running' || row.state === 'yours');
  const label = manual ? 'Stop' : { assigned: 'Run', running: 'Pause', waiting: 'Run', paused: 'Resume', mr: 'Open MR', merged: 'Open MR', done: 'Run again', failed: 'Retry', nochange: 'Run again' }[row.state];
  const primary = row.state === 'waiting' || row.state === 'paused';
  if (row.state === 'running' || manual) return stopBtn(row.stopping, async () => {
    await call('jira.stop', { key: row.key });
    await after?.();
  }, { label, ...(manual ? { title: 'Stop working on it with the agent now – Run goes on in the same conversation later' } : {}) });
  return h('button', { class: `btn small${primary ? ' primary' : ''}`, onclick: (e) => {
    e.stopPropagation();
    void act(e.currentTarget, async () => {
      if (atMr) await api.openExternal(row.mr);
      // Run asks where the work is done and how (Run's window)
      else if (!(await runDialog(row, agentOf?.()))) return;
      await after?.();
    });
  } }, label);
}

const MODE_TIP = {
  auto: 'Auto: the agent does the issue by itself and opens the merge request. It asks you nothing – it decides with sensible assumptions. A note you add while it works reaches it at once.',
  manual: 'Manual: you work on the issue with the agent in a conversation, as in a project. It asks you before it does what needs your yes, and you write to it as you like. Commit, Push and Create merge request are yours, in its Git tab; Finish closes the work.',
};

/**
 * Run's window: where the work of an issue is done – Local (an open project: the work goes on a
 * branch of its own in that folder) or Git (a repository of the git server and the branch it goes
 * to) – and how: Auto or Manual. A first note for the agent goes with it. Resolves true when it ran.
 */
async function runDialog(row, agent, opts = {}) {
  const place = await call('jira.place', { key: row.key });
  const start = place.choice ?? (place.configured ? { source: { kind: 'git', repo: place.configured }, mode: 'auto' } : place.sibling ? { source: place.sibling.source, mode: place.sibling.mode } : undefined);
  let where = start?.source.kind ?? (place.server.ready ? 'git' : 'local');
  // the queue does issues by itself: Auto only
  let mode = opts.queue ? 'auto' : start?.mode ?? 'auto';
  const err = h('div', { class: 'banner fail', role: 'alert', style: 'display:none;margin:0' });
  const whereSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Where the work is done' });
  const modeSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'How' });
  // Local: an open project
  const projects = place.projects;
  const projSel = h('select', { class: 'inp', 'aria-label': 'Project', style: 'flex:1;min-width:0' });
  /** (the folder of the earlier work is not there any more: none is chosen in its place) */
  const fillProj = (want) => set(projSel, want && !projects.some((p) => p.path === want) ? h('option', { value: '', selected: true }, `${want} is not there any more – choose a project`) : null, ...(projects.length ? projects.map((p) => h('option', { value: p.path, disabled: !p.git, selected: p.path === want ? true : undefined }, `${p.name}${p.git ? ` · ${p.branch ?? 'detached'}` : ' – not a git repository'}`)) : [h('option', { value: '' }, 'No project is open')]));
  fillProj(start?.source.kind === 'local' ? start.source.dir : undefined);
  // a folder not among the projects yet: its repository joins them (Projects) – the issue's work tree never does
  const openProj = h('button', { class: 'btn small', type: 'button', 'data-open-project': '', title: 'Open a folder of a git repository – it joins your projects (Projects) as well. The issue\'s work tree does not: it is the issue\'s, and Clean removes it.', onclick: () => act(openProj, async () => {
    const path = await api.pickFolder();
    if (!path) return;
    err.style.display = 'none';
    try {
      const p = await call('jira.openLocal', { path });
      const i = projects.findIndex((x) => x.path === p.path);
      if (i >= 0) projects[i] = p;
      else projects.unshift(p);
      fillProj(p.path);
      paintProj();
      void lookOpen();
      void loadSide();
    } catch (e) {
      set(err, e.message);
      err.style.display = '';
    }
  }) }, 'Open project…');
  const projInfo = h('div', { class: 'muted', style: 'font-size:12px;line-height:1.5' });
  // a work tree of the folder's repository (the folder stays yours), or the folder itself (your IDE sees the work at once)
  let inPlace = start?.source.kind === 'local' && start.source.inPlace === true;
  const placeSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Work tree or in the project' });
  const PLACE_TIP = {
    tree: 'Work tree: Kurultay works in a copy of this repository of its own (git worktree), beside your folder. Your folder, its branch and your changes stay as they are – you go on working there meanwhile. To build and try the work, open the work tree in your IDE (the Work tree button on the issue).',
    project: 'In project: Kurultay works in this folder itself – the project your IDE has open sees the work as it is done, to build and try at once. The folder is the work\'s while it runs: no other issue in it, nor a session; your changes not committed stay yours (only the work\'s files are committed). Manual asks at the first commit: a new branch, or the one the folder is on; Auto makes a new one at once.',
  };
  // the merge request that is open for the issue's branch at the place chosen, once the server said it: Run updates that one
  // (Manual, when it is not the one of the issue's work: it starts on that branch, and the first commit asks)
  let open;
  let looks = 0;
  const placeAt = () => (where === 'local' ? projSel.value : repoSel.value);
  const goesOn = () => (open?.at === placeAt() ? `${open.label}${open.into ? ` into ${open.into}` : ''} is open: ${mode === 'auto' || open.known ? 'the work goes on on its branch and updates it' : 'the work starts on its branch, and the first commit asks whether it stays there'}.` : '');
  const lookOpen = async () => {
    const n = ++looks;
    const at = placeAt();
    const { mr } = await call('jira.request', { key: row.key, source: sourceNow() }).catch(() => ({}));
    if (n !== looks) return;
    open = mr && { ...mr, at };
    paintProj();
    paintGit();
  };
  const paintProj = () => {
    const p = projects.find((x) => x.path === projSel.value);
    const from = p?.branch ?? 'its branch';
    set(placeSeg, ...[['tree', 'Work tree'], ['project', 'In project']].map(([k, label]) => h('button', { type: 'button', 'aria-pressed': String(inPlace === (k === 'project')), title: PLACE_TIP[k], 'data-place': k, onclick: () => { inPlace = k === 'project'; paintProj(); } }, label)));
    const remote = p?.remote ? `The merge request goes to ${p.remote}.` : 'It has no remote (origin): the work is committed, not pushed.';
    set(projInfo, !p ? 'Open the folder of a git repository (Open project…).' : inPlace
      ? `The work is done in ${p.name} itself${goesOn() ? '' : mode === 'manual' ? `, from ${from}: the first commit asks for its branch` : `, on a branch of its own made from ${from}`} – your IDE sees it as it is done. ${goesOn() || remote}`
      : `The work is done in a work tree of this repository (git worktree)${goesOn() ? '' : `, from ${from}${mode === 'manual' ? ': the first commit asks for its branch' : ', on a branch of its own'}`} – ${p.name} and its branch stay as they are, so you can go on working there. ${goesOn() || remote}`);
  };
  projSel.addEventListener('change', () => { paintProj(); void lookOpen(); });
  const localPane = h('div', { class: 'runpane', 'data-pane': 'local' }, h('label', { class: 'muted', style: 'font-size:12px' }, 'Project'), h('div', { class: 'runrow' }, projSel, openProj), placeSeg, projInfo);
  // Git: a repository of the server, and the branch the work goes to
  // (with no access token its repositories cannot be listed: git's own sign-in may do, for one whose address is known)
  const search = h('input', { class: 'inp', type: 'search', placeholder: place.server.ready ? `Look for a repository of ${place.server.name}, or type its address …` : 'The address of a repository (https://… or git@…)', 'aria-label': 'Look for a repository' });
  const repoSel = h('select', { class: 'inp', 'aria-label': 'Repository', style: 'width:100%' });
  const branchSel = h('select', { class: 'inp', 'aria-label': 'Branch', style: 'width:100%' });
  const gitInfo = h('div', { class: 'muted', style: 'font-size:12px;line-height:1.5' });
  const gitHint = place.server.ready ? null : h('div', { class: 'muted', style: 'font-size:12px;line-height:1.5' }, `${place.server.name}'s repositories are listed here when its address and token are in `, h('a', { href: '#/settings/git' }, 'Settings › Git'), '.');
  let repos = [];
  /** the repository whose branches are shown */
  let copy = '';
  const paintGit = () => copy && set(gitInfo, `Kurultay works in its own copy of ${copy}: ${goesOn() || 'a branch of its own from the branch chosen above, and the merge request to it.'}`);
  const startRepo = start?.source.kind === 'git' ? start.source.repo : undefined;
  const startTarget = start?.source.kind === 'git' ? start.source.target : undefined;
  /** the branch the person chose here: it stays when the branches are read again */
  let picked;
  /** the branch of a repository that is not to be changed without a word: the one chosen here, or before */
  const ownBranch = (repo) => (picked?.repo === repo && picked.branch) || (repo === startRepo && startTarget) || '';
  let searches = 0;
  /** the address that was typed last */
  let byAddress;
  async function loadRepos() {
    const n = ++searches;
    const typed = search.value.trim();
    // (one the server's list does not have, by its address)
    const address = /^((https?|ssh|file):\/\/|[^@\s/]+@[^:\s/]+:)\S*[^/\s]\/[^/\s]+$/i.test(typed) ? typed : undefined;
    set(gitInfo);
    if (address || !place.server.ready) {
      byAddress = address;
      const known = address ?? (typed ? undefined : startRepo);
      set(repoSel, h('option', { value: known ?? '' }, known ?? `${place.server.name} is not set up`));
      return loadBranches();
    }
    // (the one chosen before is shown, and can be taken, while the server's list is read)
    if (startRepo && !repoSel.options.length) {
      set(repoSel, h('option', { value: startRepo }, startRepo));
      set(branchSel, h('option', { value: startTarget ?? '' }, startTarget || 'Reading the branches …'));
    }
    let found = [];
    let failed;
    try {
      found = (await call('jira.repos', { search: search.value })).repos;
    } catch (e) {
      failed = e.message;
    }
    // (another word was typed meanwhile: that answer counts)
    if (n !== searches) return;
    repos = found;
    if (failed) set(gitInfo, failed);
    // (half an address is no repository: what was chosen before comes back)
    const keep = (repoSel.value === byAddress && !copy ? '' : repoSel.value) || startRepo;
    byAddress = undefined;
    // the repository chosen before stays in the list (also when the server does not list it) – unless a word is looked for
    const all = keep && !search.value.trim() && !repos.some((r) => r.url === keep) ? [{ path: keep, url: keep }, ...repos] : repos;
    set(repoSel, all.length ? all.map((r) => h('option', { value: r.url, selected: r.url === keep }, r.path)) : h('option', { value: '' }, 'No repository found'));
    await loadBranches();
  }
  async function loadBranches() {
    const repo = repoSel.value;
    copy = '';
    if (!repo) return set(branchSel, h('option', { value: '' }, '–'));
    // (the one chosen before can be taken at once, and when the server does not say its branches now)
    const kept = ownBranch(repo);
    set(branchSel, h('option', { value: kept }, kept || 'Reading the branches …'));
    try {
      const b = await call('jira.branches', { repo, ...(repo === byAddress ? { typed: true } : {}) });
      if (repo !== repoSel.value) return;
      const own = ownBranch(repo);
      const gone = own && !b.branches.includes(own);
      const want = own || b.default;
      set(branchSel, gone ? h('option', { value: '', selected: true, 'data-gone': own }, `${own} is not on the server any more – choose a branch`) : null,
        b.branches.map((n) => h('option', { value: n, selected: n === want }, n === b.default ? `${n} (default)` : n)));
      copy = repos.find((r) => r.url === repo)?.path ?? repo;
      paintGit();
      void lookOpen();
    } catch (e) {
      if (repo !== repoSel.value) return;
      set(branchSel, h('option', { value: kept }, kept || 'The branches could not be read'));
      set(gitInfo, e.message);
    }
  }
  search.addEventListener('input', debounce(() => void loadRepos(), 300));
  repoSel.addEventListener('change', () => void loadBranches());
  branchSel.addEventListener('change', () => { picked = { repo: repoSel.value, branch: branchSel.value }; void lookOpen(); });
  const gitPane = h('div', { class: 'runpane', 'data-pane': 'git' }, h('label', { class: 'muted', style: 'font-size:12px' }, 'Repository'), search, repoSel, h('label', { class: 'muted', style: 'font-size:12px' }, 'Branch'), branchSel, gitHint, gitInfo);
  const note = h('textarea', { class: 'inp area', rows: '3', 'aria-label': 'First note', placeholder: 'A first note for the agent (optional) – a clarification or an extra goal; it reads it with the issue …' });
  const noted = noteBox(note, () => issueSkills(row.key, sourceNow()), () => place.model, () => place.pictures);
  noted.files.look();
  /** where the work is done, as the window shows it now */
  const sourceNow = () => (where === 'local' ? { kind: 'local', dir: projSel.value, ...(inPlace ? { inPlace: true } : {}) } : { kind: 'git', repo: repoSel.value, target: branchSel.value });
  const modeInfo = h('div', { class: 'muted', style: 'font-size:12px;line-height:1.5' });
  const paneHost = h('div');
  function paint() {
    set(whereSeg, ...[['local', 'Local', 'An open project on this computer: the work is done in that folder'], ['git', 'Git', `A repository of ${place.server.name}: Kurultay works in its own copy`]].map(([k, label, tip]) => h('button', { type: 'button', 'aria-pressed': String(where === k), title: tip, 'data-where': k, onclick: () => { where = k; paint(); void lookOpen(); } }, label)));
    set(modeSeg, ...[['auto', 'Auto'], ['manual', 'Manual']].map(([k, label]) => h('button', { type: 'button', 'aria-pressed': String(mode === k), title: opts.queue && k === 'manual' ? 'The queue does issues by themselves, one after another – Run an issue to work on it with the agent (Manual)' : MODE_TIP[k], disabled: opts.queue && k === 'manual' ? true : undefined, 'data-mode': k, onclick: () => { mode = k; paint(); paintProj(); paintGit(); } }, label)));
    set(modeInfo, MODE_TIP[mode]);
    set(paneHost, where === 'local' ? localPane : gitPane);
    err.style.display = 'none';
  }
  paint();
  paintProj();
  void loadRepos();
  void lookOpen();
  const body = h('div', { class: 'runbody', style: 'display:flex;flex-direction:column;gap:10px' },
    h('div', { style: 'display:flex;align-items:center;gap:10px;flex-wrap:wrap' }, h('b', { class: 'mono', style: 'font-size:13px' }, row.key), h('span', { class: 'muted ell', style: 'font-size:13px;flex:1;min-width:0' }, row.title ?? '')),
    h('div', { class: 'runrow' }, h('span', { class: 'muted', style: 'font-size:12px;width:56px' }, 'Where'), whereSeg),
    paneHost,
    modeSeg,
    modeInfo,
    noted.el,
    err);
  return new Promise((resolve) => {
    const prev = document.activeElement;
    const close = (v) => {
      back.remove();
      document.removeEventListener('keydown', key, true);
      prev?.focus?.();
      resolve(v);
      leftBoxes();
    };
    const key = (e) => {
      // (a menu or a file open over the window takes Esc first)
      if (e.key === 'Escape' && !document.querySelector('.popmenu, .fileview')) { e.preventDefault(); close(false); }
    };
    const run = h('button', { class: 'btn primary', 'data-run': '', onclick: async () => {
      const source = sourceNow();
      const how = mode;
      const sent = await noted.files.send(run, async (text) => {
        try {
          const gone = source.kind === 'git' && branchSel.selectedOptions[0]?.dataset.gone;
          if (gone) throw new Error(`choose a branch: ${gone} is not on the server any more`);
          const hand = { key: row.key, source, ...(text ? { note: text } : {}) };
          await (opts.queue ? call('jira.queue.add', { ...hand, title: row.title }) : call('jira.run', { ...hand, mode: how, ...(agent ? { agent } : {}) }));
        } catch (e) {
          err.textContent = e.message;
          err.style.display = '';
          return false;
        }
        return true;
      }, { empty: true, here: true });
      if (!sent) return;
      if (opts.queue) {
        toast(`${row.key} is in the queue.`);
        return close(true);
      }
      toast(`${row.key} is handed over – ${how === 'manual' ? 'work on it with the agent' : 'the agent does it by itself'}.`);
      close(true);
      location.hash = `#/jira/${encodeURIComponent(row.key)}`;
    } }, opts.queue ? 'Queue' : 'Run');
    const back = h('div', { class: 'modal-back', onclick: (e) => e.target === back && close(false) },
      h('div', { class: 'modal ask rundlg', role: 'dialog', 'aria-modal': 'true', 'aria-label': `${opts.queue ? 'Queue' : 'Run'} ${row.key}` },
        h('header', {}, h('b', {}, `${opts.queue ? 'Queue' : 'Run'} ${row.key}`)),
        h('div', { class: 'askbody' }, body),
        h('footer', {}, h('button', { class: 'btn', onclick: () => close(false) }, 'Cancel'), run)));
    document.body.append(back);
    document.addEventListener('keydown', key, true);
    run.focus();
  });
}

/** Add an issue to the queue – its window asks where the work is done, for every issue – or take it off (a queued one shows its place). */
function queueToggle(row, after) {
  const queued = row.queued;
  return h('button', { class: 'btn small', title: queued ? `#${queued} in the queue – click to take it off` : 'Do it after the ones before it, by itself', 'aria-label': queued ? `Remove ${row.key} from the queue` : `Add ${row.key} to the queue`, onclick: (e) => {
    e.stopPropagation();
    void act(e.currentTarget, async () => {
      if (queued) {
        await call('jira.queue.remove', { key: row.key });
        toast(`${row.key} is off the queue.`);
      } else if (row.mode === 'manual') await call('jira.queue.add', { key: row.key }); // (worked on with you: refused, and why)
      else if (!(await runDialog(row, undefined, { queue: true }))) return;
      await after?.();
    });
  } }, icon(queued ? 'x' : 'queue'), queued ? `Queued #${queued}` : 'Queue');
}

const QSTATE = { running: ['Running', 's-running'], queued: ['Queued', 's-waiting'], paused: ['Paused', 's-paused'] };
const DONE_STATE = { 'merge-request': ['Merge request', 's-mr'], 'no-change': ['No change', 's-nochange'], failed: ['Failed', 's-failed'], 'no-repo': ['No repository', 's-failed'], waiting: ['Waiting for a model', 's-paused'], working: ['Interrupted', 's-paused'], 'not started': ['Not started', 's-failed'] };

/** The queue: Jira issues done one after another, by themselves – and what the done ones came to. */
function queueScreen() {
  const count = h('b', { style: 'font-size:14px' });
  const pause = h('button', { class: 'btn', onclick: (e) => act(e.currentTarget, async () => { await call('jira.queue.pause', { paused: !data?.paused }); await refresh(); }) });
  const list = h('div', { class: 'qlist', role: 'list', 'aria-label': 'Queued issues' });
  const hist = h('div', { class: 'qlist', role: 'list', 'aria-label': 'Done' });
  const clear = h('button', { class: 'btn small', onclick: (e) => act(e.currentTarget, async () => { await call('jira.queue.clearHistory'); await refresh(); }) }, 'Clear');
  let data;
  const el = h('main', { class: 'screen' },
    h('header', { class: 'topbar' }, h('h1', {}, 'Queue')),
    h('div', { class: 'page' },
      h('p', { class: 'lead' }, 'Jira issues and merge request reviews done one after another, by themselves: when one is done the next one starts – also after the app was closed. Add issues with Queue on Jira issues and merge requests with Add to queue in Review (a review of the queue is published as soon as it is done); Stop on a running one pauses the queue.'),
      h('div', { class: 'toolbar' }, count, h('span', { class: 'grow' }),
        h('button', { class: 'btn', onclick: (e) => act(e.currentTarget, () => refresh()) }, icon('refresh'), 'Refresh'),
        pause,
        h('a', { class: 'btn primary', href: '#/jira' }, icon('plus'), 'Add issues')),
      list,
      h('div', { class: 'toolbar', style: 'margin-top:10px' }, h('b', { style: 'font-size:14px' }, 'Done'), h('span', { class: 'grow' }), clear),
      hist));
  async function refresh() {
    data = await call('jira.queue').catch((e) => (toast(e.message, true), { items: [], history: [] }));
    S.queue = data;
    renderSide();
    const reviews = data.items.filter((i) => i.review).length;
    count.textContent = `${reviews ? `${data.items.length} in the queue – ${plural(data.items.length - reviews, 'issue')}, ${plural(reviews, 'review')}` : `${data.items.length} ${data.items.length === 1 ? 'issue' : 'issues'} in the queue`}${data.paused ? ' · paused' : ''}`;
    pause.textContent = data.paused ? 'Go on' : 'Pause';
    pause.className = `btn${data.paused ? ' soft' : ''}`;
    setClosed(pause, !data.items.length);
    const move = (k, by, label, dis) => h('button', { class: 'iconbtn', title: label, 'aria-label': `${label}: ${k}`, disabled: dis, onclick: (e) => act(e.currentTarget, async () => { await call('jira.queue.move', { key: k, by }); await refresh(); }) }, icon(by < 0 ? 'up' : 'down'));
    set(list, data.items.length
      ? data.items.map((i, n) => h('div', { class: `qrow${i.state === 'running' ? ' live' : ''}`, role: 'listitem' },
          h('span', { class: 'qpos' }, String(i.position)),
          h('a', { class: 'qmain', href: i.review ? `#/review/${encodeURIComponent(i.review)}` : `#/jira/${encodeURIComponent(i.key)}` }, h('span', { class: 'mono qkey' }, i.key), h('span', { class: 'qt' }, i.review ? `Review: ${i.title ?? ''}` : (i.title ?? '')), i.detail ? h('small', {}, i.detail) : h('small', {}, 'added ', since(i.added))),
          h('span', { class: `pill ${QSTATE[i.state][1]}` }, h('i'), QSTATE[i.state][0]),
          h('span', { class: 'qact' },
            i.state === 'running' ? stopBtn(i.stopping, async () => { await (i.review ? call('reviews.stop', { id: i.review }) : call('jira.stop', { key: i.key })); await refresh(); }) : [
              move(i.key, -1, 'Move up', n === 0 || data.items[n - 1]?.state === 'running'),
              move(i.key, 1, 'Move down', n === data.items.length - 1),
              h('button', { class: 'iconbtn', title: 'Take it off the queue', 'aria-label': `Remove ${i.key} from the queue`, onclick: (e) => act(e.currentTarget, async () => { await call('jira.queue.remove', { key: i.key }); await refresh(); }) }, icon('x')),
            ])))
      : h('div', { class: 'empty' }, 'Nothing in the queue. ', h('a', { href: '#/jira' }, 'Jira issues'), ' – Queue on an issue puts it here.'));
    setClosed(clear, !data.history.length);
    set(hist, data.history.length
      ? data.history.map((x) => {
          const st = DONE_STATE[x.status] ?? [capital(x.status), x.review && x.status.startsWith('reviewed') ? 's-done' : 's-waiting'];
          return h('div', { class: 'qrow', role: 'listitem' },
            h('span', { class: 'qpos done' }, '✓'),
            h('a', { class: 'qmain', href: x.review ? `#/review/${encodeURIComponent(x.review)}` : `#/jira/${encodeURIComponent(x.key)}` }, h('span', { class: 'mono qkey' }, x.key), h('span', { class: 'qt' }, x.title ?? ''), h('small', {}, since(x.at), x.error ? ` · ${x.error}` : '')),
            h('span', { class: `pill ${st[1]}` }, h('i'), st[0]),
            h('span', { class: 'qact' }, x.mr ? h('button', { class: 'btn small', onclick: () => api.openExternal(x.mr) }, 'Open merge request') : null));
        })
      : h('div', { class: 'empty' }, 'No issue done from the queue yet.'));
  }
  void refresh();
  return { el, refresh: (topic, _id, live) => (topic === 'queue' || topic === 'jira' || (topic === 'reviews' && !live) ? refresh() : undefined) };
}

// ---------- merge request reviews ----------

const REVIEW_GROUPS = [
  ['reviewing', 'Reviewing'],
  ['draft', 'Draft – not published'],
  ['unreviewed', 'Unreviewed'],
  ['changed', 'Changed since review'],
  ['reviewed', 'Reviewed'],
];
const REVIEW_SCOPES = [['all', 'All'], ['forme', 'For me to review'], ['mine', 'Mine']];
const SEVERITIES = [['blocker', 'Blocker'], ['major', 'Major'], ['minor', 'Minor'], ['nit', 'Nit']];

/** A finding as Markdown: where it stands, how grave it is, what the reviewer says and the fix. */
function findingText(f) {
  const sev = SEVERITIES.find(([v]) => v === f.severity)?.[1] ?? f.severity;
  const parts = [`## ${f.path}:${f.line} – ${f.unsure ? 'Not certain' : sev}${f.state === 'applied' ? ' (applied)' : ''}`, f.body.trim()];
  if (f.suggestion) {
    // a fence longer than any in the code, so the code cannot close it
    const fence = '`'.repeat(Math.max(3, ...(f.suggestion.match(/`+/g) ?? []).map((x) => x.length + 1)));
    parts.push('Suggested:', `${fence}${langOfPath(f.path) ?? ''}\n${f.suggestion}\n${fence}`);
  } else if (f.suggestion === '') parts.push('Suggested: the line is taken out.');
  return parts.join('\n\n');
}

/** A whole review as Markdown: what was reviewed, the summary, every finding (the unsure ones last), what was not looked at. */
const reviewText = (what, summary, findings, gaps) => `${[`# Review: ${what}`, summary?.trim(), ...[...findings].sort((a, b) => Number(!!a.unsure) - Number(!!b.unsure)).map(findingText), gaps?.length ? `## Not reviewed\n\n${gaps.map((g) => `- ${g}`).join('\n')}` : ''].filter(Boolean).join('\n\n')}\n`;

/** Copy on one finding or comment (text: read when it is pressed). */
const copyFindingBtn = (where, text) => h('button', { class: 'iconbtn', title: 'Copy this finding', 'aria-label': `Copy the finding on ${where}`, onclick: (e) => act(e.currentTarget, async () => { await api.copy(text()); toast('The finding is on the clipboard.'); }) }, icon('copy'));

/** Copy of a whole review: none while it has nothing to copy. */
const copyReviewBtn = (review, text) => (review.findings.length || review.summary
  ? h('button', { class: 'btn small', title: 'The summary and every finding, as Markdown', onclick: (e) => act(e.currentTarget, async () => { await api.copy(text()); toast('The review is on the clipboard.'); }) }, icon('copy'), 'Copy review')
  : null);

/** The findings a second look could neither confirm nor refute: apart, under the certain ones. */
const unsureHead = (n, note) => h('div', { class: 'rvunsure', 'data-unsure': String(n) }, h('h3', {}, 'Not certain'), h('small', {}, note));

/** What a review did not look at, and why. */
const gapsEl = (gaps) => (gaps?.length ? h('details', { class: 'rvgaps', open: gaps.length <= 5 }, h('summary', {}, `Not reviewed (${gaps.length})`), h('ul', {}, gaps.map((g) => h('li', {}, g)))) : null);

/** What the second look took out, and why: one closed line – none of it is published, and a wrong "wrong" can be seen. */
const leftOutEl = (list) => h('details', { class: 'rvgaps', 'data-left-out': String(list.length) },
  h('summary', {}, `${plural(list.length, 'finding')} left out by the second look`),
  h('ul', {}, list.map((f) => h('li', {}, h('span', { class: 'mono' }, `${f.path}:${f.line}`), ` · ${SEVERITIES.find(([v]) => v === f.severity)?.[1] ?? f.severity}`, markdownEl(f.body, 'md'), markdownEl(`Left out because: ${f.why}`, 'md')))));

const reviewMark = (m) => (m.running ? 'running' : m.group === 'reviewed' ? 'done' : 'waiting');

/** The filter of the Review panel: kept for the next time the app opens. */
const reviewFilter = (() => {
  let f = { source: 'gitlab', scope: 'all', text: '', project: '' };
  try {
    f = { ...f, ...JSON.parse(window.localStorage.getItem('reviewFilter') ?? '{}') };
    // a filter kept by 0.3.18 chose projects in a list: its single choice is kept
    if (Array.isArray(f.projects)) f.project = f.projects.length === 1 ? String(f.projects[0]) : f.project;
    delete f.projects;
    if (typeof f.project !== 'string') f.project = '';
    if (f.source !== 'local') f.source = 'gitlab';
  } catch {
    /* no storage: the default */
  }
  return {
    get: () => f,
    set(change) {
      f = { ...f, ...change };
      try {
        window.localStorage.setItem('reviewFilter', JSON.stringify(f));
      } catch {
        /* not kept */
      }
    },
  };
})();

function reviewsShown() {
  const f = reviewFilter.get();
  const words = f.text.toLowerCase().split(/\s+/).filter(Boolean);
  return reviewsInScope().filter((m) => (!f.project || m.project === f.project) && words.every((w) => `${m.title} ${m.project}!${m.iid} ${m.author.name} ${m.author.username} ${m.sourceBranch} ${m.targetBranch}`.toLowerCase().includes(w)));
}

/** The merge requests of the chosen kind (all, for me, mine): what the project filter and the text then narrow. */
function reviewsInScope(scope = reviewFilter.get().scope) {
  return (S.reviews?.items ?? []).filter((m) => (scope === 'forme' ? m.forMe : scope === 'mine' ? m.mine : true));
}

/** A model as the app shows it: its short name when Settings › Models gives one, else its name. */
const modelLabel = (name) => (S.status?.models ?? []).find((m) => m.name === name)?.alias || name;

/**
 * The model of a work does not answer: go on with another one, or the same one is tried again – by itself when the time
 * is up. One element for a work: it stays in its place while the model is tried again, and only its time starts anew.
 */
const stuckBars = new Map();
function stuckBar(q) {
  let b = stuckBars.get(q.run);
  if (!b) {
    const txt = h('span', { class: 'txt' });
    const again = h('button', { class: 'btn small' });
    const sel = h('select', { class: 'inp', 'aria-label': 'Another model' });
    const other = h('button', { class: 'btn small green', title: 'From now on this work is done with it' }, 'Go on with it');
    const go = (btn, model) => act(btn, () => call('models.answer', { run: q.run, model }));
    again.addEventListener('click', () => go(again, ''));
    other.addEventListener('click', () => go(other, sel.value));
    b = { el: h('div', { class: 'result wait question stuck', role: 'status' }, txt, again, sel, other) };
    b.paint = () => {
      const now = b.q;
      const trying = now.tryingMs !== undefined;
      const s = trying ? Math.floor((Date.now() - b.at + now.tryingMs) / 1000) : Math.max(0, Math.ceil((now.leftMs - (Date.now() - b.at)) / 1000));
      const name = modelLabel(now.model);
      txt.textContent = trying ? `${now.text}. Trying it again … ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : now.text;
      again.hidden = trying;
      again.textContent = `Try ${name} again (${s})`;
      sel.hidden = other.hidden = !now.others.length;
    };
    b.fill = () => {
      const sig = JSON.stringify(b.q.others);
      if (b.sig === sig) return;
      b.sig = sig;
      set(sel, b.q.others.map((o) => h('option', { value: o.key }, modelLabel(o.name))));
    };
    stuckBars.set(q.run, b);
  }
  Object.assign(b, { q, at: Date.now() });
  b.fill();
  b.paint();
  b.tick ??= window.setInterval(() => {
    if (b.el.isConnected) return b.paint();
    window.clearInterval(b.tick);
    b.tick = undefined;
  }, 1000);
  return b.el;
}

/** The git server in use, by its name: GitLab or Azure DevOps (Settings › Git). */
const gitName = () => (S.status?.gitKind === 'azure' ? 'Azure DevOps' : 'GitLab');
/** what a request is called there */
const requestWord = () => (S.status?.gitKind === 'azure' ? 'pull request' : 'merge request');

/** What the Review panel shows: the git server's merge (pull) requests, or the projects open here (a local review). */
function reviewSource(r) {
  const f = reviewFilter.get();
  const pick = (v) => {
    if (reviewFilter.get().source === v) return;
    reviewFilter.set({ source: v });
    // the screen of the other kind is left for the start of this one
    if (route().name === 'review' && route().arg) location.hash = '#/review';
    else renderSide();
    void loadSide();
    S.screen?.refresh?.('review-source');
  };
  const tab = (v, label, title) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(f.source === v), title, onclick: () => pick(v) }, label);
  void r;
  return h('div', { class: 'rvsource', role: 'tablist', 'aria-label': 'What to review' },
    tab('gitlab', 'Git', `The open ${requestWord()}s of your ${gitName()}`),
    tab('local', 'Local', 'The projects open here: what is not committed, or a branch against another – nothing goes to the git server'));
}

/** The Review panel: GitLab or Local on top; GitLab's merge requests in their groups with a filter, or the projects open here. */
function reviewPanel(r) {
  return [reviewSource(r), ...[reviewFilter.get().source === 'local' ? localPanel(r) : gitlabPanel(r)].flat()];
}

/** The projects open in the app, for a local review: each with its branch and how many files are changed. */
function localPanel(r) {
  const list = S.local;
  if (!list) return h('div', { class: 'scroll' }, h('div', { class: 'note' }, 'Reading the projects …'));
  const on = r.name === 'review' && r.arg.startsWith('local/') ? r.arg.slice(6) : '';
  return h('div', { class: 'scroll', 'aria-label': 'Projects to review' },
    h('div', { class: 'sub' }, `${plural(list.length, 'project')} · reviewed here, nothing goes to the git server`),
    list.map((p) => {
      const rv = p.review;
      const st = p.running ? 'running' : rv?.status === 'done' ? (rv.open ? 'waiting' : 'done') : rv?.status === 'failed' ? 'failed' : 'waiting';
      return h('a', { class: `item${on === p.root ? ' on' : ''}${p.git ? '' : ' dim'}`, href: `#/review/local/${encodeURIComponent(p.root)}`, title: p.root, 'data-local': p.root },
        mark(st, p.running ? 'being reviewed' : rv ? `${rv.findings} findings` : 'not reviewed'),
        h('span', { class: 'txt' }, h('span', { class: 'key' }, p.name), h('span', { class: 't' }, localState(p, 'detached'))),
        rv?.open ? h('span', { class: 'badge', title: 'findings not applied yet' }, String(rv.open)) : null);
    }),
    list.length ? null : h('div', { class: 'note' }, 'No project is open – open one in Projects.'));
}

/** what git says of a project's folder, in a line */
function localState(p, detached) {
  if (!p.git) return 'not a git repository';
  if (p.reading) return 'reading the folder …';
  return [p.branch ?? detached, p.changed ? plural(p.changed, 'changed file') : p.error ? '' : 'nothing changed', p.error].filter(Boolean).join(' · ');
}

/** The merge requests of GitLab in their groups, with a filter on top. */
function gitlabPanel(r) {
  const data = S.reviews;
  if (!data) return h('div', { class: 'scroll' }, h('div', { class: 'note' }, 'Reading the merge requests …'));
  // what is missing is said (the address, the token, or settings that cannot be read) – not one text for all of them
  if (!data.configured) return h('div', { class: 'scroll' }, h('div', { class: 'note', 'data-review-setup': '' }, data.error || 'Git is not set up: the address of GitLab or Azure DevOps and an access token are needed', ' – ', h('a', { href: '#/settings/git' }, 'open Settings › Git')));
  const f = reviewFilter.get();
  // two lists, the project first: the projects that have open merge requests (each with how many it
  // has, of the kind chosen below), then the kind. Both only filter what is shown here: they never
  // redraw the panel, so a list stays open while the app updates other things.
  // (they fill what is on the page: the list and the select made here are not, when the panel was drawn over the one before)
  const project = h('select', { class: 'rvproject', 'aria-label': 'Project', onchange: (e) => {
    reviewFilter.set({ project: e.currentTarget.value });
    fill(side.querySelector('.scroll'));
  } });
  const fillProjects = (sel) => {
    const cur = reviewFilter.get();
    const counts = new Map();
    for (const m of reviewsInScope(cur.scope)) counts.set(m.project, (counts.get(m.project) ?? 0) + 1);
    // a chosen project with no merge request (of this kind, or any more) stays in the list: it is still the filter
    const names = [...new Set([...counts.keys(), ...(cur.project ? [cur.project] : [])])].sort((a, b) => a.localeCompare(b));
    // (no number at "All projects": it reads as that many projects; how many merge requests there are is under the filter)
    set(sel, h('option', { value: '', selected: !cur.project }, 'All projects'), names.map((n) => h('option', { value: n, selected: cur.project === n, title: n }, `${n} (${counts.get(n) ?? 0})`)));
    sel.value = cur.project;
  };
  const scope = h('select', { class: 'rvscope', 'aria-label': 'Which merge requests', onchange: (e) => {
    reviewFilter.set({ scope: e.currentTarget.value });
    fillProjects(side.querySelector('.rvproject'));
    fill(side.querySelector('.scroll'));
  } }, REVIEW_SCOPES.map(([v, l]) => h('option', { value: v, selected: f.scope === v }, l)));
  const text = h('input', { class: 'rvfind', type: 'search', placeholder: 'Search in these – title, author, branch …', 'aria-label': 'Filter merge requests', value: f.text, oninput: (e) => {
    reviewFilter.set({ text: e.currentTarget.value });
    fill(side.querySelector('.scroll'));
  } });
  const list = h('div', { class: 'scroll', 'aria-label': 'Merge requests' });
  const fill = (to) => {
    const shown = reviewsShown();
    set(to,
      h('div', { class: 'sub' }, data.fetchedAt ? [data.error ? 'tried ' : 'read ', since(data.fetchedAt)] : 'not read yet', ` · ${shown.length === data.items.length ? plural(data.items.length, 'merge request') : `${shown.length} of ${data.items.length}`}${data.more ? ' (the server has more)' : ''}`),
      data.error ? h('div', { class: 'note', style: 'color:var(--red)', title: data.error }, data.error.slice(0, 200)) : null,
      data.missing && !data.error ? h('div', { class: 'note', title: data.missing }, data.missing.slice(0, 200)) : null,
      REVIEW_GROUPS.map(([g, label]) => {
        const items = shown.filter((m) => m.group === g);
        if (!items.length) return null;
        const key = `review:${g}`;
        const open = !!reviewFilter.get().text.trim();
        return [foldHead(key, { cls: 'day', name: label, open, data: { 'data-group': g } }, `${label} `, h('span', { class: 'badge' }, String(items.length))),
          !open && SHUT.has(key) ? null : items.map((m) => h('a', { class: `item${r.name === 'review' && r.arg === m.id ? ' on' : ''}`, href: `#/review/${encodeURIComponent(m.id)}`, title: `${m.project}!${m.iid} · ${m.author.name} · ${m.sourceBranch} → ${m.targetBranch}` },
            mark(reviewMark(m), m.running ? 'being reviewed' : label),
            h('span', { class: 'txt' }, h('span', { class: 'key' }, `${m.project.split('/').pop()}!${m.iid}`, m.draft ? h('small', { class: 'whole' }, ' · draft') : null, m.userNotes ? h('small', { class: 'whole' }, ` · ${plural(m.userNotes, 'comment')}`) : null, m.jira ? h('small', { class: 'whole' }, ` · ${m.jira.key}`) : null), h('span', { class: 't' }, m.title)),
            m.jira?.comments ? h('span', { class: 'badge', 'data-comments': String(m.jira.comments), title: `${plural(m.jira.comments, 'comment')} not answered – Kurultay's work for ${m.jira.key}` }, String(m.jira.comments)) : null))];
      }),
      shown.length || data.error || (data.missing && !data.items.length) ? null : h('div', { class: 'note' }, data.items.length ? 'No merge request matches the filter.' : 'No merge request is open.'));
  };
  fillProjects(project);
  fill(list);
  return [h('div', { class: 'rvfilter' }, project, scope, text), list];
}

const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

/** A few lines of a change, as a diff: the commented line is the last "+" or the marked one. */
function codeLines(code, path, at) {
  const lang = langOfPath(path);
  return h('div', { class: 'diff rvcode' }, h('div', { class: 'dlines' }, code.map((c) => h('div', { class: `dl ${c.kind === 'add' ? 'add' : 'ctx'}${c.line === at ? ' at' : ''}` }, h('span', { class: 'ln' }, String(c.line)), h('span', { class: 'dm' }, c.kind === 'add' ? '+' : ' '), tokensEl(highlight(c.text, lang))))));
}

/** Lines of a change with the line numbers of both sides (old, new), the last one being the commented line. */
function hunkLines(code, path) {
  const lang = langOfPath(path);
  return h('div', { class: 'diff rvcode rvhunk', 'aria-label': 'The commented lines' }, h('div', { class: 'dlines' }, code.map((c, i) => h('div', { class: `dl ${c.kind === 'add' ? 'add' : c.kind === 'del' ? 'del' : 'ctx'}${i === code.length - 1 ? ' at' : ''}` },
    h('span', { class: 'ln' }, c.old === undefined ? '' : String(c.old)), h('span', { class: 'ln' }, c.line === undefined ? '' : String(c.line)), h('span', { class: 'dm' }, c.kind === 'add' ? '+' : c.kind === 'del' ? '-' : ' '), tokensEl(highlight(c.text, lang))))));
}

/**
 * A long diff that scrolls sideways, with its scrollbar at the lower edge of the screen: the diff's own one would
 * be under its last line, out of sight. Hidden when every line fits.
 */
function wideDiff(cls, rows) {
  const lines = h('div', { class: 'dlines' }, rows);
  const box = h('div', { class: `diff ${cls}` }, lines);
  const wide = h('div');
  const bar = h('div', { class: 'dscroll', hidden: true }, wide);
  // the same value set again sends no scroll event: the two do not answer each other
  box.addEventListener('scroll', () => { bar.scrollLeft = box.scrollLeft; });
  bar.addEventListener('scroll', () => { box.scrollLeft = bar.scrollLeft; });
  const size = new window.ResizeObserver(() => {
    wide.style.width = `${box.scrollWidth}px`;
    bar.hidden = box.scrollWidth <= box.clientWidth;
    bar.scrollLeft = box.scrollLeft;
  });
  size.observe(box);
  size.observe(lines);
  return [box, bar];
}

/** A comment's text as it is shown: GitLab's suggestion block as a code block in the language of the file it is on (`path`), Kurultay's mark as a badge (not as text). */
function commentText(body, path) {
  return body.replace(/<sub>— Kurultay[^<]*<\/sub>\s*$/, '').replace(/(```|~~~)suggestion(?::[-+\d]+)?\n/g, `$1${langOfPath(path)}\n`).trim();
}

/** Review: the open merge requests; one of them with what was said on it and Kurultay's review. */
function reviewScreen(id) {
  // the panel beside it is of its kind, wherever it was opened from (the work list, a link)
  if (id) reviewFilter.set({ source: id.startsWith('local/') ? 'local' : 'gitlab' });
  if (id?.startsWith('local/')) return localReviewScreen(id.slice(6));
  if (!id && reviewFilter.get().source === 'local') {
    const el = h('main', { class: 'screen' },
      h('header', { class: 'topbar' }, h('h1', {}, 'Review – local')),
      h('div', { class: 'page' },
        h('p', { class: 'lead' }, 'A review of a project open here, on this computer – nothing goes to the git server. Choose a project on the left: the models read what is not committed yet, or the branch against another one, in the project – with the review skills of its language – and write their findings under the lines of the change.'),
        h('p', { class: 'lead' }, 'A finding with a fix is applied to its file with Apply (or all of them with Apply all), and Discard puts the files back. A finding without a fix goes to the agent with Fix with AI: it weighs it with you first. Both go on in the project, where you commit and push. Once every finding is applied, fixed or skipped and all of it is pushed, the review is done and cleared.')));
    return { el, refresh: (topic) => (topic === 'review-source' && reviewFilter.get().source !== 'local' ? show() : undefined) };
  }
  if (!id) {
    const counts = h('div', { class: 'toolbar' });
    const el = h('main', { class: 'screen' },
      h('header', { class: 'topbar' }, h('h1', {}, 'Review')),
      h('div', { class: 'page' },
        h('p', { class: 'lead' }, `The open ${requestWord()}s of your ${gitName()}. Choose one on the left: you see what was said on it, and Review lets the models read the change – in the project, with the review skills of its language – and write their findings line by line. A review you start here is a draft you can edit before you publish it; Add to queue reviews it when its turn comes and publishes at once.`),
        counts,
        h('p', { class: 'lead' }, 'The rules of a review are skills with the tag review (Skills): give them languages: [cpp] and standard: ">=17" to use them for that language and standard only. Kurultay brings general, C, C++ and Java rules of its own; a skill of yours with the same name takes the place of one of them.')));
    const fill = () => {
      // (not read yet: not "0")
      const items = S.reviews?.items;
      set(counts, S.reviews?.configured === false
        ? h('span', { class: 'chip' }, 'Git is not set up – ', h('a', { href: '#/settings/git' }, 'Settings › Git'))
        : REVIEW_GROUPS.map(([g, label]) => h('span', { class: 'chip', 'data-count': g }, `${label}: ${items ? items.filter((m) => m.group === g).length : '…'}`)));
    };
    fill();
    return { el, refresh: (topic) => (topic === 'reviews' ? fill() : topic === 'review-source' && reviewFilter.get().source === 'local' ? show() : undefined), status: fill, counts: fill };
  }

  // the agent picked for the next review of this merge request (none: the one of the settings)
  const pick = {};
  const title = h('h1', {}, '');
  const sub = h('span', { class: 'rvsub' });
  const pill = h('span', { class: 'pill s-waiting' }, h('i'), h('span'));
  // nothing above the middle but what the merge request is: its buttons are in the right bar (Stop of a review that
  // runs: in its progress, in the middle – as in a session)
  const actions = h('div', { class: 'iacts', role: 'group', 'aria-label': 'The review' });
  const body = h('div', { class: 'page rvpage' });
  const notes = reviewNotesBox({ id }, () => pick.model);
  // whether the agent has room for a review in the model's window
  const fit = windowLine('review', () => ({ agent: pick.value, model: pick.model }));
  const card = h('div', { class: 'scard' }, h('section', {}, barTop(h('h2', { class: 'cap' }, 'REVIEW')), actions));
  const aside = h('aside', { class: 'details', 'aria-label': 'Review', style: 'width:320px' }, card);
  const middle = h('div', { class: 'issuemid rvmid' }, body, notes.el);
  const el = h('main', { class: 'screen' },
    h('header', { class: 'issuehead' }, h('div', { class: 'titles' }, sub, title), pill),
    h('div', { class: 'issuebody' }, middle, rightBar(aside)));
  // Fix with AI: the comments being worked on, the conversation under them, the Git panel of their work tree beside it
  let work;
  const fixes = h('section', { class: 'fixlist', 'aria-label': 'Comments being fixed' });
  // what Push said when it closed the work: shown until the screen is left or the changes are reviewed
  let ended = '';
  let data;
  /** the findings whose editor is open: another Edit leaves one open in which something was typed */
  const editing = new Set();

  const run = (btn, fn) => act(btn, async () => {
    await fn();
    await refresh(true);
    void loadSide();
  });

  /** a review runs, or its comments are being sent */
  const busyHere = () => data.running || !!data.publishing;
  /** its progress with Stop: a place of its own, drawn also while the rest waits for a text that is being typed */
  const doing = h('div', { style: 'display:contents' });
  const drawDoing = () => setInPlace(doing, busyHere() ? progress(data.review ?? { phase: 'starting', findings: [] }) : null);
  /** what was typed in the editor of a finding and is not saved: its editor is drawn again with it */
  const typed = new Map();
  /** the review they are of (each counts its findings from the first) */
  let typedOf;
  const closeEditor = (f) => {
    typed.delete(f);
    editing.delete(f);
  };
  const openEditor = (f) => {
    for (const x of [...editing]) if (!typed.has(x)) editing.delete(x);
    editing.add(f);
    render();
  };
  function header() {
    const { mr, review, running, publishing } = data;
    title.textContent = mr.title;
    set(sub, mr.webUrl ? h('button', { class: 'linkbtn mono', type: 'button', title: `Open in ${gitName()}`, onclick: () => api.openExternal(mr.webUrl) }, `${mr.project}!${mr.iid}`) : h('span', { class: 'mono' }, `${mr.project}!${mr.iid}`), ` · ${mr.author.name || mr.author.username} · ${mr.sourceBranch} → ${mr.targetBranch}${mr.draft ? ' · draft' : ''}`, mr.updatedAt ? [' · changed ', since(mr.updatedAt)] : null);
    const at = data.fix?.work;
    const g = publishing ? ['Publishing', 's-running'] : running ? ['Reviewing', 's-running'] : at ? (at.running ? ['Working', 's-running'] : ['Your turn', 's-paused']) : { draft: ['Draft – not published', 's-paused'], unreviewed: ['Unreviewed', 's-waiting'], changed: ['Changed since review', 's-paused'], reviewed: ['Reviewed', 's-done'] }[data.group];
    pill.className = `pill ${g[1]}`;
    pill.lastChild.textContent = g[0];
    const queued = (S.queue?.items ?? []).find((i) => i.review === id);
    const testing = testingNow();
    // drawn again only when what they show changed (a select drawn anew closes under the pointer)
    const sig = JSON.stringify([mr.webUrl, running, publishing, queued?.position, testing, review?.status, data.group]);
    if (actions.dataset.sig === sig) return;
    actions.dataset.sig = sig;
    void fit.look();
    set(actions,
      running || publishing ? h('span', { class: 'muted', style: 'font-size:12px' }, `${publishing ? 'Publishing' : 'Reviewing'} – Stop is in its progress.`) : [
        queued ? null : h('div', { class: 'iarow' }, agentPicker('review', pick, () => void fit.look())),
        queued ? null : h('div', { class: 'iarow' }, modelPicker(pick, () => { notes.look(); void fit.look(); })),
        queued ? null : fit.el,
        h('div', { class: 'iarow' }, h('button', { class: 'btn primary', disabled: testing || !!queued, title: testing ? 'The models are being tested – start it when the test is done' : queued ? 'It is in the queue' : 'The agent reads the change and writes its findings; you publish them', onclick: (e) => run(e.currentTarget, startReview) }, data.group === 'changed' && data.since ? 'Review the changes' : review ? 'Review again' : 'Review')),
        h('div', { class: 'iarow' }, queued
          ? h('button', { class: 'btn small', title: `#${queued.position} in the queue – click to take it off`, onclick: (e) => run(e.currentTarget, async () => { await call('jira.queue.remove', { key: queued.key }); toast('The review is off the queue.'); }) }, icon('x'), `Queued #${queued.position}`)
          : h('button', { class: 'btn small', title: 'Review it when its turn comes, and publish the comments at once', onclick: (e) => run(e.currentTarget, async () => { await call('reviews.queue', { id, label: `${mr.project}!${mr.iid}`, title: mr.title }); toast('In the queue: its comments are published when the review is done.'); }) }, icon('queue'), 'Add to queue')),
      ],
      mr.webUrl ? h('div', { class: 'iarow' }, h('button', { class: 'btn small', onclick: () => api.openExternal(mr.webUrl) }, `Open in ${gitName()}`)) : null);
  }

  const startReview = async () => {
    await call('reviews.start', { id, ...(pick.value ? { agent: pick.value } : {}), ...(pick.model ? { model: pick.model } : {}) });
    ended = '';
  };

  const drawProgress = runProgress(() => run(null, () => call('reviews.stop', { id })));
  const progress = (review) => drawProgress(data.publishing
    ? { what: 'publishing', title: 'Sending the comments', notes: review.findings.length ? [`${review.findings.filter((f) => f.state === 'published').length} of ${review.findings.length}`] : [], stopping: data.stopping, publishing: true }
    : { what: 'reviewing', title: capital(review.phase ?? 'working'), notes: reviewNotes(review), activity: review.activity, now: review.now, stopping: data.stopping });

  function facts(review) {
    const chips = [
      ...review.languages.map((l) => h('span', { class: 'chip', title: l.from ? `from ${l.from}` : 'the build files do not say which standard' }, `${l.label}${l.version ? ` ${l.version}` : ''}`)),
      ...review.skills.map((k) => h('span', { class: 'chip', title: k.builtin ? 'one of Kurultay\'s own review skills' : `your skill, from ${k.source}` }, icon('skills'), k.name)),
      review.agent ? h('span', { class: 'chip', 'data-agent': '' }, review.agent) : null,
      review.model ? h('span', { class: 'chip' }, review.model.split('@')[0]) : null,
      review.files ? h('span', { class: 'chip' }, `${plural(review.files, 'file')} · +${review.added} −${review.removed}`) : null,
      review.since ? h('span', { class: 'chip', title: `what changed since commit ${review.since.slice(0, 10)}` }, 'the changes since the last review') : null,
      review.sinceGone ? h('span', { class: 'chip', title: `commit ${review.sinceGone.slice(0, 10)}, which was reviewed last, is neither on the server nor on this computer any more: what changed since cannot be told` }, 'the whole merge request – the commit reviewed last is gone') : null,
    ].filter(Boolean);
    return chips.length ? h('div', { class: 'rvfacts' }, chips) : null;
  }

  function finding(f, review, canEdit) {
    // (while the comments are sent, or a review runs, it is closed: it opens again with what was typed)
    const editingThis = editing.has(f.id) && canEdit;
    const sev = h('select', { class: 'rvsev', 'aria-label': 'Severity', disabled: !canEdit }, SEVERITIES.map(([v, l]) => h('option', { value: v, selected: f.severity === v }, l)));
    sev.addEventListener('change', () => run(null, () => call('reviews.edit', { id, finding: f.id, severity: sev.value })));
    const text = h('textarea', { class: 'inp area', 'aria-label': 'Comment', rows: '4' });
    const had = typed.get(f.id);
    text.value = had?.body ?? f.body;
    const sug = h('textarea', { class: 'inp area mono', 'aria-label': 'Suggested code', rows: '2', placeholder: 'Suggested code for this line (empty: none)' });
    sug.value = had?.suggestion ?? f.suggestion ?? '';
    for (const x of [text, sug]) x.addEventListener('input', () => typed.set(f.id, { body: text.value, suggestion: sug.value }));
    return h('article', { class: `rvf sev-${f.severity}${f.state === 'failed' ? ' failed' : ''}`, 'data-finding': f.id, 'data-state': f.state },
      h('div', { class: 'rvfhead' },
        h('span', { class: 'mono rvloc' }, `${f.path}:${f.line}`),
        f.asked ? h('small', { title: `the reviewer named line ${f.asked}, which is not part of the change` }, ` (near line ${f.asked})`) : null,
        h('span', { class: 'grow' }),
        f.state === 'published' ? h('span', { class: 'pill s-done' }, h('i'), f.general ? 'Sent as a general comment' : 'Published') : sev,
        canEdit && !editingThis ? h('button', { class: 'btn small', onclick: () => openEditor(f.id) }, 'Edit') : null,
        copyFindingBtn(`${f.path}:${f.line}`, () => findingText(f)),
        canEdit ? h('button', { class: 'iconbtn', title: 'Take this comment out', 'aria-label': `Remove the comment on ${f.path}:${f.line}`, onclick: (e) => run(e.currentTarget, () => call('reviews.edit', { id, finding: f.id, remove: true })) }, icon('trash')) : null),
      f.code?.length ? codeLines(f.code, f.path, f.line) : null,
      editingThis
        ? h('div', { class: 'rvedit' }, text, sug,
            h('div', { class: 'toolbar' }, h('span', { class: 'grow' }),
              h('button', { class: 'btn small', onclick: () => { closeEditor(f.id); render(); } }, 'Cancel'),
              h('button', { class: 'btn small primary', onclick: (e) => run(e.currentTarget, async () => {
                const said = { body: text.value, suggestion: sug.value };
                await call('reviews.edit', { id, finding: f.id, ...said });
                // (the server is asked before the screen is drawn again: another editor may be opened meanwhile)
                Object.assign(data.review?.findings.find((x) => x.id === f.id) ?? {}, said);
                closeEditor(f.id);
              }) }, 'Save')))
        : [markdownEl(f.body, 'md rvbody'), f.suggestion ? h('div', { class: 'rvsug' }, h('small', {}, 'Suggested'), codeBlock(f.suggestion, langOfPath(f.path))) : null],
      f.error ? h('div', { class: 'note', style: 'color:var(--red);padding:6px 0 0' }, `Not sent: ${f.error}`) : null);
  }

  /** What the person changed or took out after it had got to the merge request: it is put right there by hand, with their own words. */
  const byHand = () => (data.review?.byHand?.length ? part('byhand', JSON.stringify([data.review.byHand, busyHere()]), () => h('section', { class: 'rvsection', 'aria-label': `To put right on the ${requestWord()}`, 'data-by-hand': '' },
    h('div', { class: 'toolbar' }, h('h2', {}, `To put right on the ${requestWord()}`), h('span', { class: 'grow' }),
      h('button', { class: 'btn small', type: 'button', disabled: busyHere() || undefined, title: 'It is put right there: these lines go', onclick: (e) => run(e.currentTarget, () => call('reviews.byHandDone', { id })) }, 'Done')),
    data.review.byHand.map((x) => h('article', { class: 'rvd' },
      h('div', { class: 'rvfhead' }, h('span', { class: 'mono rvloc' }, x.at), h('small', {}, x.text ? 'It had got there before you changed it. Your words:' : 'It had got there before you took it out: delete it there.')),
      x.text ? codeBlock(x.text, 'markdown') : null)))) : null);

  const mrReviewText = (review, summary = review.summary) => reviewText(`${data.mr.project}!${data.mr.iid} – ${data.mr.title}`, summary, review.findings, review.gaps);

  function draft(review) {
    const open = review.findings.filter((f) => f.state !== 'published');
    const done = review.findings.filter((f) => f.state === 'published');
    const unsure = open.filter((f) => f.unsure);
    const findingPart = (f) => part(`finding ${f.id}`, JSON.stringify([f, canEdit, editing.has(f.id)]), () => finding(f, review, canEdit));
    const canEdit = !busyHere();
    // (a review that failed, or was stopped, before it found anything has nothing to publish: a comment taken out of the one before it waits for the next)
    const nothing = !data.running && (review.status === 'failed' || (review.status === 'stopped' && !review.summary?.trim())) && !review.findings.length;
    const waiting = !nothing && (open.length > 0 || !!review.takenOut?.length || !review.summaryPublished);
    // the draft this one was to take the place of: it is kept while this one has not come to its end
    const older = !data.running && review.before && review.before.status !== 'published';
    const summary = autosize(h('textarea', { class: 'inp area', 'aria-label': 'Summary', rows: '4', disabled: !canEdit || !!review.summaryPublished }));
    summary.value = review.summary ?? '';
    summary.addEventListener('change', () => run(null, () => call('reviews.summary', { id, summary: summary.value })));
    const head = data.publishing ? 'Being published' : data.running ? 'Findings so far' : review.status === 'published' ? 'Kurultay\'s last review' : nothing ? (review.status === 'stopped' ? 'The review was stopped' : 'The review failed') : 'Draft – not on the merge request yet';
    // (one place that stays, as the findings in it do: a button of theirs that is moved while it is pressed loses the click)
    return setInPlace(part('draft', '', () => h('section', { class: 'rvsection', 'aria-label': 'Kurultay review' })),
      h('div', { class: 'toolbar' }, h('h2', {}, head), review.endedAt ? h('small', { style: 'color:var(--muted)' }, since(review.endedAt)) : null, h('span', { class: 'grow' }),
        // the summary as it stands in its box: what was just typed there is not saved yet
        copyReviewBtn(review, () => mrReviewText(review, summary.value)),
        canEdit && (waiting || nothing) ? h('button', { class: 'btn small', onclick: async (e) => { if (nothing || await ask('Throw this draft away?', `The findings that are not published are deleted. What is already on the merge request stays there.${older ? ' The draft from before it comes back.' : ''}`, { ok: 'Discard', danger: true })) await run(e.currentTarget, () => call('reviews.discard', { id })); } }, 'Discard') : null,
        // (a comment open in its editor: what was typed there would not be sent)
        canEdit && waiting ? h('button', { class: 'btn small green', disabled: !!editing.size || undefined, title: editing.size ? 'A comment is being edited – save it or cancel first' : 'Each finding goes on its line of the merge request, then the summary as a comment', onclick: (e) => run(e.currentTarget, async () => { const r = await call('reviews.publish', { id }); toast(r.error ? r.error : 'The review is on the merge request.', !!r.error && !/^stopped by you/.test(r.error)); }) }, icon('send'), open.length ? `Publish ${plural(open.length, 'comment')}` : review.summaryPublished ? `Look on the ${requestWord()}` : 'Publish the summary') : null),
      review.newer ? h('div', { class: 'fwarn', 'data-newer': '' }, `${review.newer} – this is the draft from before it, as you left it.`) : null,
      nothing && review.error === 'stopped' ? h('div', { class: 'note', style: 'padding:0' }, `It was stopped before it found anything: there is nothing to publish. ${data.group === 'changed' && data.since ? 'Review the changes' : 'Review again'} starts it from the beginning.`) : review.error ? h('div', { class: 'rverr' }, review.error) : null,
      older ? h('div', { class: 'fwarn', 'data-older': '' }, 'This is what the new review found before it ended. The draft from before it comes back when you discard this one, and goes when you publish this one.') : null,
      review.unseen ? h('div', { class: 'fwarn' }, review.unseen) : null,
      facts(review),
      nothing ? null : h('div', { class: 'rvsummary' }, h('small', {}, review.summaryPublished ? 'Summary (published)' : 'Summary – the closing comment'), review.summaryPublished || !canEdit ? markdownEl(review.summary || '—', 'md') : summary),
      open.filter((f) => !f.unsure).map(findingPart),
      unsure.length ? unsureHead(unsure.length, 'The code does not say whether these are problems. They are published as questions; take out the ones you can answer.') : null,
      unsure.map(findingPart),
      review.leftOut?.length ? part('left out', JSON.stringify(review.leftOut), () => leftOutEl(review.leftOut)) : null,
      gapsEl(review.gaps),
      // what this review already put on the merge request is in the conversation below
      done.length && open.length ? h('small', { style: 'color:var(--muted)' }, `${plural(done.length, 'comment')} of this review ${done.length === 1 ? 'is' : 'are'} already published.`) : null,
      !review.findings.length && !nothing && !data.running ? h('div', { class: 'note', style: 'padding:0' }, review.leftOut?.length ? 'No line comments: the second look left out what was found.' : 'No line comments: the reviewer found nothing to put on a line.') : null);
  }

  /**
   * Fix with AI: every comment waiting goes to an agent, in a work tree of the merge request's branch – whatever is open
   * in Kurultay stays as it is. The work is done here: the comments, the conversation under them, the Git panel beside it.
   */
  async function fixWithAi(btn) {
    ended = '';
    await act(btn, async () => {
      const r = await call('reviews.fix', { id });
      if (r.stopped) return void (await refresh());
      toast(`${plural(r.comments, 'comment')} with the agent: it weighs ${r.comments === 1 ? 'it' : 'them'} first and changes nothing.`);
      await refresh();
      void loadSide();
    });
  }
  const fixBtn = (n, label = 'Fix with AI') => (data.fix?.phase ? h('span', { class: 'fixstart', role: 'status' }, h('span', { class: 'chip', 'data-fix-phase': '' }, `${capital(data.fix.phase)} …`), stopBtn(data.fix.stopping, () => run(null, () => call('reviews.fixCancel', { id }))))
    : n ? h('button', { class: 'btn small primary', 'data-fix-ai': '', title: `Every comment waiting goes to the agent with the code it is on, in a work tree of ${data.mr.sourceBranch}. It weighs each one and changes nothing; you say what is done. Your folder stays as it is.`, onclick: (e) => fixWithAi(e.currentTarget) }, icon('send'), `${label} (${n})`) : null);

  /** What each comment stands at, over the conversation: the agent's words, and the person's choice – Do it or Skip */
  function fixRow(c, busy) {
    const d = data.discussions.find((x) => x.id === c.id);
    const choose = (o) => run(null, () => call('reviews.fixChoose', { id, comment: c.id, ...o }));
    const seg = (on, label, value) => h('button', { type: 'button', 'aria-pressed': String(on), disabled: busy, title: busy ? 'The agent is working' : '', onclick: () => (on ? undefined : choose({ do: value })) }, label);
    const why = c.do === false ? h('input', { class: 'inp', 'aria-label': `Why comment ${c.n} is skipped`, placeholder: `Why not – written on the ${requestWord()} (empty: nothing is written)`, value: c.why ?? '', disabled: busy }) : null;
    why?.addEventListener('change', () => choose({ why: why.value }));
    why?.addEventListener('keydown', (e) => e.key === 'Enter' && why.blur());
    const there = d?.url ? h('button', { class: 'linkbtn', type: 'button', onclick: () => api.openExternal(d.url) }, `Open in ${gitName()}`) : null;
    const lines = d?.code?.length || there ? h('div', { class: 'fixlines', style: 'display:none' }, d.code?.length ? hunkLines(d.code, d.path) : null, there) : null;
    const name = d && !d.path ? 'General' : c.where;
    const where = lines ? h('button', { class: 'linkbtn mono rvloc', type: 'button', 'aria-expanded': 'false', title: d.code?.length ? 'Show the lines it is on' : 'More of it', onclick: (e) => {
      const open = lines.style.display === 'none';
      lines.style.display = open ? '' : 'none';
      e.currentTarget.setAttribute('aria-expanded', String(open));
    } }, name) : h('span', { class: 'mono rvloc' }, name);
    return h('article', { class: 'rvd fixrow', 'data-fix': c.id, 'data-do': c.do === undefined ? '' : String(c.do) },
      h('div', { class: 'rvfhead' }, h('b', {}, `${c.n}.`), where, h('span', { class: 'grow' }),
        c.done ? h('span', { class: 'pill s-done' }, h('i'), 'Done') : null,
        h('span', { class: 'seg', role: 'group', 'aria-label': `Comment ${c.n}` }, seg(c.do === true, 'Do it', true), seg(c.do === false, 'Skip', false))),
      lines,
      h('div', { class: 'fixsaid' }, h('b', {}, `${c.by}: `), markdownEl(commentText(d?.notes[0]?.body ?? c.text, d?.path), 'md rvbody')),
      (d?.notes ?? []).slice(1).map((n) => h('div', { class: 'fixsaid' }, h('b', {}, `${n.author.name || n.author.username}: `), markdownEl(commentText(n.body, d?.path), 'md rvbody'))),
      c.agent ? h('div', { class: 'fixsaid muted', 'data-agent-says': '' }, h('b', {}, 'Agent: '), markdownEl(c.agent, 'md rvbody')) : c.silent ? h('div', { class: 'muted', 'data-silent': '' }, 'No answer for this comment could be read – see the conversation.') : busy ? h('div', { class: 'muted' }, 'The agent is weighing it …') : null,
      c.anyway ? h('div', { class: 'fwarn', 'data-anyway': c.anyway }, `It is on Skip, but the agent ${c.anyway === 'said' ? 'says that it did it' : 'changed the line it is on'} – View diff shows what it changed.`) : null,
      why);
  }
  function drawFixes() {
    const w = data.fix.work;
    const busy = w.running;
    const rest = data.discussions.filter((d) => !w.rows.some((c) => c.id === d.id));
    const r = data.review;
    const others = rest.length || (r && showsDraft(r));
    setInPlace(fixes,
      data.error ? h('div', { class: 'rverr' }, data.error) : null,
      data.running && data.stuck ? stuckBar(data.stuck) : null,
      doing,
      byHand(),
      part('fixhead', JSON.stringify([w.rows.length, busy, w.todo, data.fix.phase, data.fix.stopping, data.fix.waiting.length]), () => h('div', { class: 'toolbar' }, h('h2', {}, `Comments · ${w.rows.length}`), h('span', { class: 'grow' }),
        fixBtn(data.fix.waiting.length, 'Give it the new ones'),
        h('button', { class: 'btn small primary', type: 'button', 'data-fix-do': '', disabled: busy || !w.todo, title: busy ? 'The agent is working – wait for it to finish, or stop it' : w.todo ? 'The agent does the comments on Do it, and leaves the others' : 'No comment on Do it is left to do', onclick: (e) => run(e.currentTarget, () => call('reviews.fixDo', { id })) }, w.todo ? `Do what I chose (${w.todo})` : 'Do what I chose'))),
      w.rows.map((c) => part(`fix ${c.id}`, JSON.stringify([c, busy, data.discussions.find((d) => d.id === c.id)]), () => fixRow(c, busy))),
      // what else is on the merge request, and Kurultay's own review of it
      // (one place that stays, as the draft in it does)
      others ? setInPlace(part('rest', '', () => h('details', { class: 'fixrest' })),
        part('resthead', '', () => h('summary', {}, `Also on the ${requestWord()}`)),
        r && showsDraft(r) ? draft(r) : null,
        rest.length ? part('resttalk', JSON.stringify([rest, data.jira, data.fix]), () => conversation(rest)) : null) : null);
  }

  /** the work on the comments: its conversation in the middle, its Git panel on the right (made once per conversation) */
  function showWork() {
    const w = data.fix.work;
    if (work?.id !== w.session) {
      const v = sessionScreen(w.session, undefined, { embed: true, fix: true, onClosed: (text) => {
        ended = text;
        toast(text);
        void refresh(true);
        void loadSide();
      } });
      work = { id: w.session, v };
      set(middle, fixes, v.el);
      set(aside, v.aside);
      aside.style.width = '380px';
    }
    const sig = JSON.stringify([w.dir, w.running, w.sent, busyHere()]);
    if (work.sig !== sig) {
      work.sig = sig;
      work.v.setExtras(undefined, () => ({
        where: folderButtons({ path: w.dir, kind: 'tree' }, `The work tree of !${data.mr.iid}: open it in your IDE to build and try the work`),
        more: [
          h('button', { class: 'btn small', type: 'button', disabled: !w.sent || busyHere() || undefined, title: 'A review of what was pushed since the last one', onclick: (e) => run(e.currentTarget, startReview) }, 'Review the changes'),
          h('button', { class: 'btn small danger', type: 'button', 'data-fix-stop': '', disabled: w.running || undefined, title: 'The comments wait again; the work tree goes', onclick: (e) => stopFixing(e.currentTarget) }, 'Stop fixing'),
        ],
        foot: w.sent ? '' : 'Review the changes: after the push, it looks at the new commits only.',
      }), undefined, sig);
    }
    drawFixes();
  }
  function hideWork() {
    if (!work) return;
    work = undefined;
    set(fixes);
    set(middle, body, notes.el);
    set(aside, card);
    aside.style.width = '320px';
  }
  async function stopFixing(btn) {
    const word = requestWord();
    if (!(await ask('Stop fixing?', [h('p', {}, `The conversation and its work tree go; the comments wait on the ${word} again, and nothing is written on it.`)], { ok: 'Stop fixing', small: true }))) return;
    await run(btn, async () => {
      const r = await call('reviews.fixStop', { id });
      if (!r.unsent) return;
      if (await ask('Delete what was not pushed?', [h('p', {}, `Only this work tree has it: ${r.unsent}. It is lost.`)], { ok: 'Delete', danger: true, small: true })) await call('reviews.fixStop', { id, force: true });
    });
  }

  function conversation(ds = data.discussions) {
    if (!ds.length) return null;
    const waiting = new Set(data.fix?.waiting ?? []);
    return h('section', { class: 'rvsection', 'aria-label': 'Comments on the merge request' },
      h('div', { class: 'toolbar' }, h('h2', {}, `On the ${requestWord()}`), h('small', { style: 'color:var(--muted)' }, `${plural(ds.length, 'discussion')} · ${plural(ds.reduce((n, d) => n + d.notes.length, 0), 'comment')}`),
        h('span', { class: 'grow' }),
        data.fix?.work ? null : fixBtn(waiting.size)),
      data.jira ? h('div', { class: 'note', style: 'padding:0 0 8px', 'data-jira-of': data.jira.key }, `Kurultay's work for `, h('a', { href: `#/jira/${encodeURIComponent(data.jira.key)}` }, data.jira.key), waiting.size ? ` – ${plural(waiting.size, 'comment')} not answered yet.` : ' – every comment is answered.') : null,
      ds.map((d) => h('article', { class: `rvd${d.resolved ? ' resolved' : ''}${waiting.has(d.id) ? ' waiting' : ''}`, 'data-discussion': d.id },
        h('div', { class: 'rvfhead' },
          (() => {
            const where = d.path ? `${d.path}${d.line ? `:${d.line}` : d.oldLine ? `:${d.oldLine} (old)` : ''}` : 'General';
            return d.url ? h('a', { class: 'mono rvloc', href: d.url, title: `Open this comment in ${gitName()}` }, where) : h('span', { class: 'mono rvloc' }, where);
          })(),
          h('span', { class: 'grow' }),
          d.kurultay ? h('span', { class: 'chip', title: 'written by a Kurultay review' }, 'Kurultay') : null,
          d.outdated ? h('span', { class: 'chip', title: 'made on an earlier commit of the merge request' }, 'earlier commit') : null,
          d.resolved ? h('span', { class: 'pill s-done' }, h('i'), 'Resolved') : null,
          waiting.has(d.id) ? h('span', { class: 'chip', 'data-waiting': '', title: 'not answered by Kurultay yet' }, 'Not answered') : null,
          d.kurultay && d.notes.length ? copyFindingBtn(d.path ? `${d.path}:${d.line ?? d.oldLine ?? ''}` : 'the merge request', () => `${d.path ? `## ${d.path}${d.line ?? d.oldLine ? `:${d.line ?? d.oldLine}` : ''}\n\n` : ''}${commentText(d.notes[0].body, d.path).trim()}`) : null,
          waiting.has(d.id) && d.url ? h('button', { class: 'btn small', title: `Open this comment in ${gitName()}`, onclick: () => api.openExternal(d.url) }, `Open in ${gitName()}`) : null),
        // the lines of the change the comment stands on, as on the merge request's page: the commented line last
        d.code?.length ? hunkLines(d.code, d.path) : null,
        d.notes.map((n, i) => h('div', { class: `rvnote${i ? ' reply' : ''}` },
          h('div', { class: 'rvwho' }, h('b', {}, n.author.name || n.author.username), h('small', {}, n.at ? [' · ', since(n.at)] : '')),
          markdownEl(commentText(n.body, d.path), 'md rvbody'))))));
  }

  // (as in the local review: a finding, a discussion is made anew only when it changed)
  const part = partsOf();
  const showsDraft = (r) => busyHere() || r.status !== 'published' || r.findings.some((f) => f.state !== 'published');
  function render() {
    if (!data) return;
    header();
    drawDoing();
    if (data.fix?.work) return showWork();
    hideWork();
    const r = data.review;
    const showDraft = r && showsDraft(r);
    setInPlace(body,
      ended ? part('ended', ended, () => h('div', { class: 'banner ok fixended', role: 'status', 'data-fix-ended': '' }, h('span', { class: 'txt' }, ended), h('button', { class: 'btn small', type: 'button', title: 'A review of what was pushed', onclick: (e) => run(e.currentTarget, startReview) }, 'Review the changes'))) : null,
      data.error ? h('div', { class: 'rverr' }, data.error) : null,
      data.running && data.stuck ? stuckBar(data.stuck) : null,
      doing,
      byHand(),
      data.reading ? h('div', { class: 'note', style: 'padding:0', role: 'status' }, 'The comments on it are being read …') : null,
      showDraft ? draft(r) : null,
      r && !showDraft ? h('div', { class: 'rvlast' }, h('small', {}, 'Reviewed by Kurultay ', since(r.endedAt ?? r.startedAt), ` at commit ${r.sha.slice(0, 10)}${data.group === 'changed' ? ' – the merge request has new commits since' : ''}.`), facts(r), h('div', {}, copyReviewBtn(r, () => mrReviewText(r)))) : null,
      part('conversation', JSON.stringify([data.discussions, data.jira, data.fix]), conversation),
      !data.discussions.length && !r ? h('div', { class: 'empty' }, 'Nobody has commented on this merge request yet. Review lets the models read the change and write their findings.') : null);
  }

  let waitsForBlur = false;
  /** a text box of this screen has the focus (its text is the person's, not yet saved) */
  const typing = () => {
    const at = document.activeElement;
    return !!at && (body.contains(at) || fixes.contains(at)) && (at.tagName === 'TEXTAREA' || (at.tagName === 'INPUT' && !/^(checkbox|radio|button)$/.test(at.type)));
  };
  let anew = false;
  const refresh = (fresh = false) => {
    anew ||= fresh;
    return read();
  };
  // (asked while a read is on its way: the one after it is waited for – what was pressed, Stop too, is on the screen then)
  const read = oneAtATime(async () => {
    const fresh = anew;
    anew = false;
    try {
      data = await call('reviews.get', { id, refresh: fresh });
      keepModel(pick, data.review);
      notes.look();
      // a box being typed in is not drawn anew by a refresh of the screen (the summary is saved when it is left): the
      // rest is drawn once the focus moves on – what runs, and its Stop, all the same. An open editor stays where it is
      const of = data.review?.startedAt;
      for (const f of [...editing, ...typed.keys()]) if (of !== typedOf || !data.review?.findings.some((x) => x.id === f && x.state !== 'published')) closeEditor(f);
      typedOf = of;
      if (typing()) {
        header();
        drawDoing();
        if (!waitsForBlur) {
          waitsForBlur = true;
          // (what took the focus is most often a button, pressed just now: it is drawn anew once it has its click)
          document.activeElement.addEventListener('blur', () => { waitsForBlur = false; whenReleased(() => void refresh()); }, { once: true });
        }
      } else render();
    } catch (e) {
      if (!data) set(body, h('div', { class: 'rverr' }, e.message));
      else toast(e.message, true);
    }
  });
  void refresh(true);
  return {
    el,
    refresh: (topic, cid, live) => {
      work?.v.refresh(topic, cid, live);
      if (topic === 'review-notes') return notes.refresh(topic, cid);
      // (the agent's turn began or ended: what it says of each comment)
      const mine = topic === 'session' && !live && cid === work?.id;
      return (topic === 'reviews' && (!cid || cid === id)) || topic === 'queue' || mine ? refresh() : undefined;
    },
    status: () => {
      work?.v.status?.();
      notes.look();
      return data && header();
    },
  };
}

/**
 * The person's notes on a review, under the middle of its screen (Git: the merge request, Local: the project): what
 * to look at, what to leave alone. A review is given them when it starts; one added while it runs reaches the agent
 * when its turn ends, and it reviews again with it. Each note can be deleted. It stays where it is while the screen is
 * read again (a box drawn anew loses what is typed and the click). `model`: the one picked for the next review here.
 */
function reviewNotesBox(where, model) {
  const key = where.id ? `review:${where.id}` : `local-review:${where.root}`;
  const list = h('div', { class: 'rvnotelist', role: 'list', 'aria-label': 'Notes on this review' });
  const input = h('input', { class: 'goalin', placeholder: 'Add a note for the review – what to look at or leave alone; a review that runs takes it when its turn ends …', 'aria-label': 'Add a note to the review' });
  const btn = h('button', { class: 'btn small primary', onclick: () => add() }, 'Add note');
  const files = attachments(input, { model });
  input.addEventListener('keydown', (e) => e.key === 'Enter' && void add());
  const el = h('div', { class: 'rvnotes' }, list, h('div', { class: 'goalbox withskill' }, files.el, files.plus, input, btn));
  files.dropOn(el, el.lastChild);
  let shown = '';
  function paint(notes) {
    const sig = JSON.stringify(notes);
    if (sig === shown) return;
    shown = sig;
    set(list, notes.map((n) => h('div', { class: 'rvpnote', role: 'listitem', 'data-note': n.id },
      h('span', { class: 'txt' }, wordsOf(n.text), filesRow(n.text)), h('small', { class: 'muted' }, since(n.at)),
      h('button', { class: 'iconbtn', title: 'Delete the note', 'aria-label': `Delete note ${titleOf(n.text).slice(0, 40)}`, onclick: (e) => act(e.currentTarget, async () => paint(await call('reviews.removeNote', { ...where, note: n.id }))) }, icon('x')))));
  }
  async function add() {
    const sent = await files.send(btn, (text) => call('reviews.addNote', { ...where, text }));
    if (!sent) return;
    paint(sent.done);
    toast('The note is added.');
  }
  const refresh = () => call('reviews.notes', where).then(paint).catch(() => undefined);
  void refresh();
  return { el, look: files.look, refresh: (topic, id) => (topic === 'review-notes' && id === key ? refresh() : undefined) };
}

/** A local review: one project's change – what is not committed, or the branch against another – its findings under its lines, Apply and Discard. */
function localReviewScreen(root) {
  // the agent picked for the next review here (none: the one of the settings)
  const pick = {};
  const title = h('h1', {}, root.split(/[\\/]/).pop());
  const sub = h('span', { class: 'rvsub' });
  const pill = h('span', { class: 'pill s-waiting' }, h('i'), h('span'));
  const body = h('div', { class: 'page rvpage' });
  const notes = reviewNotesBox({ root }, () => pick.model);
  // whether the agent has room for a review in the model's window
  const fit = windowLine('review', () => ({ agent: pick.value, model: pick.model }));
  // nothing above the middle but what is reviewed: Review (with its agent and model) is in the scope card, Stop in the
  // progress
  const el = h('main', { class: 'screen' },
    h('header', { class: 'issuehead' }, h('div', { class: 'titles' }, sub, title), pill),
    body, notes.el);
  let data;
  // what the next review looks at: chosen here, kept while the screen is open
  let scope = 'uncommitted';
  let target = '';
  let chosen = false;
  const run = (btn, fn) => act(btn, async () => {
    await fn();
    await refresh();
    void loadSide();
  });

  function header() {
    const { project: p, review: rv } = data;
    const running = p.running;
    set(sub, `${localState(p, 'detached HEAD')} · `, h('span', { class: 'mono' }, root));
    const g = running ? ['Reviewing', 's-running'] : !rv ? ['Not reviewed', 's-waiting'] : rv.status === 'failed' ? ['Failed', 's-failed'] : rv.status === 'stopped' ? ['Stopped', 's-stopped'] : rv.findings.some((f) => f.state === 'open') ? ['Findings open', 's-paused'] : ['Reviewed', 's-done'];
    pill.className = `pill ${g[1]}`;
    pill.lastChild.textContent = g[0];

  }

  function scopeCard() {
    const { project: p, review: rv } = data;
    if (!chosen && rv) {
      scope = rv.scope.kind;
      // (the review of another branch says nothing of what this one is compared with)
      target = rv.scope.kind === 'branch' && (!rv.branch || rv.branch === p.branch) ? rv.scope.target : '';
    }
    // (not kept until the person chose: the merge request of the branch is known a little after the screen is drawn)
    const against = target || p.target;
    const name = 'lrscope';
    const radio = (v, label) => {
      const i = h('input', { type: 'radio', name, value: v, checked: scope === v, disabled: !p.git || p.running });
      i.addEventListener('change', () => {
        scope = v;
        chosen = true;
        render();
      });
      return h('label', { class: 'lrradio' }, i, label);
    };
    const sel = h('select', { class: 'lrtarget', 'aria-label': 'Compare with', disabled: !p.git || p.running || scope !== 'branch' || !p.branches.length }, p.branches.map((b) => h('option', { value: b, selected: b === against }, b)));
    sel.addEventListener('change', () => {
      target = sel.value;
      chosen = true;
    });
    const testing = testingNow();
    void fit.look();
    const start = h('button', { class: 'btn small primary', disabled: !p.git || p.running || testing || (scope === 'branch' && !p.branches.length), title: testing ? 'The models are being tested – start it when the test is done' : 'The agent reads the change and writes its findings here', onclick: (e) => run(e.currentTarget, () => call('local.start', { root, scope, target: sel.value || against, ...(pick.value ? { agent: pick.value } : {}), ...(pick.model ? { model: pick.model } : {}) })) }, rv ? 'Review again' : 'Review');
    return h('section', { class: 'card lrscope', 'aria-label': 'What to review' },
      h('div', { class: 'lrrow', role: 'radiogroup', 'aria-label': 'What to review' },
        radio('uncommitted', 'What is not committed'),
        h('span', { class: 'lrbranch' }, radio('branch', 'This branch, against'), sel)),
      h('span', { class: 'grow' }), p.git && !p.running ? agentPicker('review', pick, () => void fit.look()) : null, p.git && !p.running ? modelPicker(pick, () => { notes.look(); void fit.look(); }) : null, start,
      p.git && !p.running ? h('div', { style: 'width:100%' }, fit.el) : null,
      p.git ? null : h('div', { class: 'note', style: 'padding:6px 0 0;width:100%' }, 'A local review compares with git: this folder is not a git repository.'));
  }

  const drawProgress = runProgress(() => run(null, () => call('local.stop', { root })));
  const progress = (rv) => drawProgress({ what: 'reviewing', title: capital(rv.phase ?? 'working'), notes: reviewNotes(rv), activity: rv.activity, now: rv.now, stopping: data.project.stopping });

  const here = stillHere(el);
  /** the work goes on in the project: the review's conversation there, with its Git panel (its way back leads here) */
  function toProject(session, tab) {
    if (tab) try { window.localStorage.setItem('kurultay.sideTab', tab); } catch { /* per viewer only */ }
    if (here()) location.hash = `#/s/${encodeURIComponent(session)}`;
  }

  function findingEl(f, rv, busy) {
    const sev = SEVERITIES.find(([v]) => v === f.severity)?.[1] ?? f.severity;
    const btns = [];
    if (f.state === 'applied') btns.push(h('span', { class: 'pill s-done' }, h('i'), 'Applied'));
    else if (f.state === 'skipped') btns.push(h('span', { class: 'pill s-stopped' }, h('i'), 'Skipped'), h('button', { class: 'btn small', disabled: busy, onclick: (e) => run(e.currentTarget, () => call('local.skip', { root, finding: f.id, on: false })) }, 'Take back'));
    else if (f.state === 'sent') btns.push(h('span', { class: 'pill s-running' }, h('i'), 'Sent to the agent'), f.session ? h('a', { class: 'btn small', href: `#/s/${encodeURIComponent(f.session)}` }, 'Open the session') : null);
    else if (f.suggestion !== undefined) btns.push(h('button', { class: 'btn small green', disabled: busy, title: 'Put this fix in the file and go on in the project: commit and push there', onclick: (e) => run(e.currentTarget, async () => { const r = await call('local.apply', { root, finding: f.id }); toast(`Applied in ${f.path}.`); toProject(r.session, 'git'); }) }, 'Apply'));
    else btns.push(h('button', { class: 'btn small', disabled: busy, title: 'The agent weighs it first and changes nothing; you go on with it in the project', onclick: (e) => run(e.currentTarget, async () => { const r = await call('local.toAgent', { root, finding: f.id }); toast('The agent weighs the finding first.'); toProject(r.session); }) }, 'Fix with AI'));
    // (also one the agent weighed: it may say that nothing should change)
    if (f.state === 'open' || f.state === 'sent') btns.push(h('button', { class: 'btn small', disabled: busy, title: 'Leave it as it is', onclick: (e) => run(e.currentTarget, () => call('local.skip', { root, finding: f.id })) }, 'Skip'));
    return h('article', { class: `rvf lrf sev-${f.severity}`, 'data-finding': f.id, 'data-state': f.state },
      h('div', { class: 'rvfhead' }, f.unsure ? null : h('span', { class: `chip sev sev-${f.severity}` }, sev), h('span', { class: 'mono rvloc' }, `${f.path}:${f.line}`), f.line !== f.reviewedLine ? h('small', { title: 'a fix above it moved the line' }, ` (line ${f.reviewedLine} at the review)`) : null, h('span', { class: 'grow' }), ...btns, copyFindingBtn(`${f.path}:${f.line}`, () => findingText(f))),
      // (a certain one stands under its line of the change)
      f.unsure && f.code?.length ? codeLines(f.code, f.path, f.reviewedLine) : null,
      markdownEl(f.body, 'md rvbody'),
      f.suggestion !== undefined ? h('div', { class: 'rvsug' }, h('small', {}, 'Fix'), codeBlock(f.suggestion || '(the line is taken out)', langOfPath(f.path))) : null);
  }

  function fileEl(file, rv, busy) {
    const lang = langOfPath(file.path);
    const mine = rv.findings.filter((f) => f.path === file.path && !f.unsure);
    const at = new Map();
    for (const f of mine) at.set(f.reviewedLine, [...(at.get(f.reviewedLine) ?? []), f]);
    const placed = new Set();
    const rows = file.rows.map((x) => {
      const line = x.kind === 'hunk'
        ? h('div', { class: 'dl hunk' }, h('span', { class: 'ln' }), h('span', { class: 'ln' }), h('span', { class: 'dm' }), x.text)
        : h('div', { class: `dl ${x.kind === 'add' ? 'add' : x.kind === 'del' ? 'del' : 'ctx'}` }, h('span', { class: 'ln' }, x.old === undefined ? '' : String(x.old)), h('span', { class: 'ln' }, x.line === undefined ? '' : String(x.line)), h('span', { class: 'dm' }, x.kind === 'add' ? '+' : x.kind === 'del' ? '-' : ' '), tokensEl(highlight(x.text, lang)));
      const here = x.kind !== 'del' && x.line !== undefined ? at.get(x.line) : undefined;
      if (!here) return line;
      for (const f of here) placed.add(f.id);
      return [line, h('div', { class: 'lrnotes' }, here.map((f) => findingEl(f, rv, busy)))];
    });
    const rest = mine.filter((f) => !placed.has(f.id));
    const head = h('summary', { class: 'lrfile' }, h('span', { class: 'mono' }, file.path), file.status === 'modified' ? null : h('small', {}, ` · ${file.status}`), h('span', { class: 'grow' }), mine.length ? h('span', { class: 'badge' }, String(mine.length)) : null, h('small', { class: 'lrstat' }, h('span', { class: 'plus' }, `+${file.added}`), ' ', h('span', { class: 'minus' }, `−${file.removed}`)));
    return h('details', { class: 'lrfilebox', 'data-file': file.path, open: mine.length > 0 || rv.files.length <= 3 },
      head,
      file.binary ? h('div', { class: 'note' }, 'A binary file.') : wideDiff('rvcode rvhunk lrdiff', rows),
      file.cut ? h('div', { class: 'note' }, `${file.cut} more lines of this file are not shown.`) : null,
      rest.length ? h('div', { class: 'lrnotes' }, rest.map((f) => findingEl(f, rv, busy))) : null);
  }

  // each part is made anew only when what it shows changed: a review brings its steps several times a second, and the
  // change of a large branch is thousands of coloured lines (a file folded or opened stays so, too)
  const part = partsOf();
  function results(rv) {
    const busy = data.project.running;
    const open = rv.findings.filter((f) => f.state === 'open' && f.suggestion !== undefined && !f.unsure);
    const unsure = rv.findings.filter((f) => f.unsure);
    const applied = rv.findings.filter((f) => f.state === 'applied');
    const what = rv.scope.kind === 'uncommitted' ? 'what is not committed' : `${rv.branch || 'this branch'} against ${rv.scope.target}`;
    return setInPlace(part('results', '', () => h('section', { class: 'rvsection', 'aria-label': 'Local review' })),
      h('div', { class: 'toolbar' }, h('h2', {}, busy ? 'Findings so far' : 'Findings'), h('small', { style: 'color:var(--muted)' }, what, rv.endedAt ? [' · ', since(rv.endedAt)] : ''), h('span', { class: 'grow' }),
        copyReviewBtn(rv, () => reviewText(`${root.split(/[\\/]/).pop()} – ${what}`, rv.summary, rv.findings, rv.gaps)),
        !busy && applied.length && rv.applied ? h('button', { class: 'btn small', title: 'Put the files the fixes changed back as they were', onclick: async (e) => { if (await ask('Put the applied fixes back?', `${plural(Object.keys(rv.applied).length, 'file')} ${Object.keys(rv.applied).length === 1 ? 'goes back to how it was' : 'go back to how they were'} before the first fix. A file you changed since is left as it is.`, { ok: 'Discard', danger: true })) await run(e.currentTarget, async () => { const r = await call('local.discard', { root }); toast(r.kept.length ? `Put back: ${plural(r.restored.length, 'file')}; left as you changed ${r.kept.length === 1 ? 'it' : 'them'}: ${r.kept.join(', ')}.` : `Put back: ${plural(r.restored.length, 'file')}.`); }); } }, 'Discard') : null,
        !busy && open.length ? h('button', { class: 'btn small green', title: 'Every open fix, in its file', onclick: (e) => run(e.currentTarget, async () => { const r = await call('local.applyAll', { root }); toast(r.skipped.length ? `Applied ${r.done}; not applied: ${r.skipped.map((x) => x.why).join('; ')}` : `Applied ${plural(r.done, 'fix', 'fixes')}.`, !!r.skipped.length); if (r.done) toProject(r.session, 'git'); }) }, `Apply all (${open.length})`) : null),
      rv.error ? h('div', { class: 'rverr' }, rv.error) : null,
      rv.unseen ? h('div', { class: 'fwarn' }, rv.unseen) : null,
      h('div', { class: 'rvfacts' },
        rv.languages.map((l) => h('span', { class: 'chip' }, `${l.label}${l.version ? ` ${l.version}` : ''}`)),
        rv.skills.map((k) => h('span', { class: 'chip' }, icon('skills'), k.name)),
        rv.agent ? h('span', { class: 'chip', 'data-agent': '' }, rv.agent) : null,
        rv.model ? h('span', { class: 'chip' }, rv.model.split('@')[0]) : null,
        rv.files.length ? h('span', { class: 'chip' }, `${plural(rv.files.length, 'file')} · +${rv.added} −${rv.removed}`) : null),
      rv.summary ? h('div', { class: 'rvsummary' }, h('small', {}, 'Summary'), markdownEl(rv.summary, 'md')) : null,
      !rv.findings.length && rv.status === 'done' && rv.files.length ? h('div', { class: 'note', style: 'padding:0' }, rv.leftOut?.length ? 'No findings: the second look left out what was found.' : 'No findings: the reviewer found nothing to put on a line.') : null,
      rv.files.map((f) => part(`file ${f.path}`, JSON.stringify([f, rv.findings.filter((x) => x.path === f.path && !x.unsure), rv.files.length <= 3, busy]), () => fileEl(f, rv, busy))),
      unsure.length ? unsureHead(unsure.length, 'The code does not say whether these are problems: you may know.') : null,
      unsure.map((f) => part(`unsure ${f.id}`, JSON.stringify([f, busy]), () => findingEl(f, rv, busy))),
      rv.leftOut?.length ? part('left out', JSON.stringify(rv.leftOut), () => leftOutEl(rv.leftOut)) : null,
      gapsEl(rv.gaps));
  }

  function render() {
    if (!data) return;
    header();
    const rv = data.review;
    setInPlace(body, scopeCard(), data.project.running && data.stuck ? stuckBar(data.stuck) : null, data.project.running ? progress(rv ?? { phase: 'starting', findings: [] }) : null, rv ? results(rv) : h('div', { class: 'empty' }, 'Not reviewed yet. Choose what to look at and press Review.'));
  }

  // what the screen shows now, as it came: a refresh that brings nothing new leaves it as it is – a button is not
  // replaced between the press and the release of a click (the click would be lost)
  let shown = '';
  const refresh = oneAtATime(async () => {
    try {
      const next = await call('local.get', { root });
      keepModel(pick, next.review);
      notes.look();
      const sig = JSON.stringify(next);
      data = next;
      if (sig !== shown) {
        shown = sig;
        render();
      }
    } catch (e) {
      if (!data) set(body, h('div', { class: 'rverr' }, e.message));
      else toast(e.message, true);
    }
  });
  void refresh();
  return { el, project: () => root, refresh: (topic, cid) => (topic === 'review-notes' ? notes.refresh(topic, cid) : topic === 'local-review' && (!cid || cid === root) ? refresh() : topic === 'review-source' && reviewFilter.get().source !== 'local' ? show() : undefined), status: () => { notes.look(); return data && header(); } };
}

function jiraScreen() {
  let filter = 'All';
  const chips = h('div', { style: 'display:flex;flex-wrap:wrap;gap:8px' });
  const refreshBtn = h('button', { class: 'btn', onclick: (e) => act(e.currentTarget, async () => { await loadSide(true); await refresh(); }) }, icon('refresh'), 'Refresh');
  const tabs = h('div', { class: 'filters', role: 'tablist', 'aria-label': 'Filter issues' });
  const body = h('div');
  const note = h('p', { class: 'muted', style: 'margin:0;font-size:12px;line-height:1.6' }, 'Every issue assigned to you that is not done. Run hands one to Kurultay and asks where the work is done – an open project (Local) or a repository of the git server and its branch (Git) – and how: Auto (by itself, to the merge request) or Manual (with you, in a conversation). Kurultay does not look at Jira by itself: what you Run or put in the queue is worked on, one at a time; a changed description or new comments are taken when you Run it again. A paused one (no model answered) goes on from where it stopped when you Run it again. Click an issue to see every stage.');
  const el = h('main', { class: 'screen' }, h('div', { class: 'page' },
    h('header', { class: 'pagehead', style: 'align-items:center' }, h('div', { class: 'titles' }, h('h1', {}, 'Jira'), chips)),
    // the buttons on the row of the filters, at its right (they go under them, still at the right, when the window is narrow)
    h('div', { class: 'filterbar' }, tabs, h('div', { class: 'filteracts' }, refreshBtn)), body, note));
  const groups = [['All', null], ['Assigned', ['assigned']], ['Waiting', ['waiting']], ['Running', ['running', 'yours']], ['Paused', ['paused']], ['Merge request', ['mr']], ['Merged', ['merged']], ['Done', ['done']], ['Failed', ['failed', 'nochange']]];
  async function refresh() {
    const j = await call('jira.list').catch((e) => ({ configured: false, issues: [], error: e.message }));
    const status = S.status ?? {};
    refreshBtn.disabled = !j.configured;
    set(chips, 
      j.configured ? h('span', { class: 'chip' }, h('i', { style: `--c:${j.error ? 'var(--red)' : 'var(--green)'}` }), `${status.jira ?? 'Jira'} · ${j.url}`) : null,
      status.git ? h('span', { class: 'chip' }, h('i', { style: `--c:${status.gitOk === false ? 'var(--red)' : 'var(--green)'}` }), status.git) : null,
      j.fetchedAt ? h('span', { class: 'chip' }, h('span', {}, j.error ? 'tried ' : 'read ', since(j.fetchedAt))) : j.reading ? h('span', { class: 'chip' }, 'reading …') : null,
    );
    set(tabs, ...groups.map(([label, sts]) => h('button', { role: 'tab', 'aria-selected': String(filter === label), onclick: () => { filter = label; void refresh(); } }, label, ' ', h('span', { style: 'opacity:.75' }, String(sts ? j.issues.filter((i) => sts.includes(i.state)).length : j.issues.length)))));
    if (!j.configured) {
      set(body, h('div', { class: 'empty' }, j.error ? `${j.error} ` : 'Jira is not set up. ', h('a', { href: '#/settings/jira' }, 'Settings › Jira'), ' – the address and a personal access token.'));
      return;
    }
    const sts = groups.find(([l]) => l === filter)[1];
    const rows = sts ? j.issues.filter((i) => sts.includes(i.state)) : j.issues;
    set(body, 
      j.error ? h('div', { class: 'banner fail', style: 'margin-bottom:12px' }, `Jira: ${j.error}`) : null,
      h('div', { class: 'table', role: 'table', 'aria-label': 'Jira issues' },
        h('div', { class: 'tr th', role: 'row' }, ...['Issue', 'Summary', 'Project', 'State', 'Last', ''].map((x) => h('span', { role: 'columnheader' }, x))),
        rows.length ? rows.map((r) => h('div', { class: 'tr', role: 'row', tabindex: '0', onclick: () => (location.hash = `#/jira/${encodeURIComponent(r.key)}`), onkeydown: (e) => e.key === 'Enter' && (location.hash = `#/jira/${encodeURIComponent(r.key)}`) },
          h('span', { class: 'k', style: 'display:flex;align-items:center;gap:8px' }, mark(jiraMark(r.state), r.key), r.key),
          h('span', { class: 'sum' }, h('span', {}, r.title), h('small', {}, r.detail)),
          h('span', { class: 'ell', title: r.repo ?? r.project }, r.project),
          h('span', {}, h('span', { class: `pill ${STATE[r.state][1]}` }, h('i'), STATE[r.state][0]), r.comments ? h('span', { class: 'badge', 'data-comments': String(r.comments), style: 'margin-left:6px', title: `${plural(r.comments, 'comment')} on its ${requestWord()} not answered – Fix with AI in Review` }, String(r.comments)) : null),
          h('span', { class: 'muted', style: 'font-size:12px' }, r.state === 'running' || !r.at ? r.last : since(r.at)),
          h('span', { class: 'acts' }, h('button', { class: 'btn small', 'aria-label': `Add a note to ${r.key}`, onclick: (e) => { e.stopPropagation(); void act(e.currentTarget, async () => { if (await addGoalDialog(r.key)) await refresh(); }); } }, '+ Add note'), r.state === 'running' ? null : queueToggle(r, refresh), r.mr && r.state !== 'mr' && r.state !== 'merged' ? h('button', { class: 'btn small', onclick: (e) => { e.stopPropagation(); void api.openExternal(r.mr); } }, 'Open MR') : null, jiraAction(r, refresh)),
        )) : h('div', { class: 'tr', style: 'cursor:default' }, h('span', { class: 'muted', style: 'grid-column:1/-1' }, j.reading ? 'Jira is being asked for your issues …' : filter === 'All' ? 'No open issue is assigned to you.' : filter === 'Assigned' ? 'Every issue assigned to you is handed to Kurultay.' : `No issue is ${filter.toLowerCase()}.`)),
      ),
    );
  }
  void refresh();
  return { el, refresh: (topic) => (topic === 'jira' || topic === 'status' ? refresh() : undefined) };
}

/** The mention of Kurultay in an issue (@kurultay, with its {…} or (…) options). */
function mentionRe(mention) {
  return new RegExp(`${mention.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s*(?:\\{(?:\\{\\{[^}]*\\}\\}|[^}])*\\}|\\([^)]*\\)))?`, 'gi');
}

/**
 * On which branch? The one question about a work's branch, the same from Commit, Push, Create merge request and Change:
 * a new one (a ready name) or the one it is on. On a branch others work on, too, the new one is chosen already, on one
 * of your own staying there. `said`: why the last answer was refused – `last`, that answer, is still in it. Undefined:
 * cancelled.
 */
async function branchWindow(q, said = '', last = {}) {
  const word = requestWord();
  const pick = (value, checked, disabled = false) => h('input', { type: 'radio', name: 'gbranch', value, checked: checked || undefined, disabled: disabled || undefined, 'data-to': value });
  const stays = last.stay ?? (last.name === undefined && !!q.stays);
  const own = pick('branch', !stays);
  const stay = pick('stay', stays, !!q.onlyNew);
  const name = h('input', { class: 'inp mono', 'aria-label': 'Branch', value: last.name ?? q.name, spellcheck: 'false', autocomplete: 'off', disabled: q.fixed || undefined });
  const into = q.targets?.length ? h('select', { 'aria-label': `The ${word} goes into` }, [...new Set([q.into, q.onInto, ...q.targets].filter(Boolean))].map((b) => h('option', { value: b, selected: b === (last.into ?? q.into) }, b))) : null;
  const sync = () => {
    name.disabled = !!q.fixed || stay.checked;
    if (!into) return;
    into.disabled = stay.checked && !q.own;
    // (a branch does not go into itself)
    if (stay.checked && q.onInto && into.value === q.on) into.value = q.onInto;
  };
  own.onchange = sync;
  stay.onchange = sync;
  sync();
  // (a click into the name says it too, also while it is off)
  const wantsName = () => {
    if (q.fixed || own.checked) return;
    own.checked = true;
    sync();
    name.focus();
  };
  name.onkeydown = okOnEnter;
  const once = q.for === 'change' ? (q.fixed ? `${q.name} is on the server already: its name stays.` : '')
    : q.local ? 'Asked once: every commit of this work goes on this branch. The repository has no remote, so nothing is pushed.' : `Asked once: Push and Create ${word} use this branch.${q.onMr ? '' : ' You can change it until the first push.'}`;
  const staying = q.onlyNew ? ` – ${q.onlyNew}` : q.local ? ''
    : q.onMr ? ` – Push updates ${q.onMr}`
    : q.own ? ` – Push sends it there${into || !q.onInto ? '' : `, its ${word} goes into ${q.onInto}`}` : ` – no ${word}, Push sends it straight there`;
  // (the branch a merge request goes into: of the new branch only – or of both, when the other can have one too)
  const target = into ? h('label', { class: q.own ? 'field' : 'pickin field' }, h('span', {}, `Its ${word} goes into`), into) : null;
  const go = ask(q.title, [
    h('div', { class: 'pickway', role: 'radiogroup', 'aria-label': 'Branch of the work' },
      h('label', { class: 'pick' }, own, h('span', {}, q.has ? 'A branch of its own' : 'A new branch')),
      h('div', { class: 'pickin', onclick: wantsName }, name),
      q.own ? null : target,
      q.on ? h('label', { class: 'pick' }, stay, h('span', {}, 'Stay on ', h('b', { class: 'mono' }, q.on), h('span', { class: 'muted' }, staying))) : null,
      q.own ? target : null),
    q.about ? h('p', { class: 'muted', 'data-about': '' }, q.about) : null,
    once ? h('p', { class: 'muted', 'data-once': '' }, once) : null,
    said ? h('div', { class: 'note', style: 'color:var(--red)', role: 'alert' }, said) : null,
  ], { ok: { commit: 'Commit', push: 'Push', create: `Create ${word}`, change: 'Change' }[q.for], focus: name.disabled ? undefined : name });
  document.querySelector('.modal.ask')?.classList.add('branchask');
  if (!(await go)) return undefined;
  return { ...(stay.checked ? { stay: true } : { name: name.value.trim() }), ...(q.on ? { on: q.on } : {}), ...(into && !into.disabled ? { into: into.value } : {}) };
}

/**
 * What Push writes under the comments of a merge request, before it is sent: done – answered with the commit; not done –
 * the person's reason; no reason: nothing is written and the comment waits. Undefined: cancelled.
 */
async function answersWindow(q) {
  const rows = q.rows.map((c) => {
    const done = h('input', { type: 'checkbox', checked: (q.canSayDone && c.done === true) || undefined, disabled: !q.canSayDone || undefined, 'aria-label': `Comment ${c.n} done` });
    const why = h('input', { class: 'inp', 'aria-label': `Why comment ${c.n} was not done`, placeholder: 'Why not – empty: nothing is written, the comment waits', value: c.do === false ? c.why ?? '' : '' });
    const sync = () => (why.style.display = done.checked ? 'none' : '');
    done.onchange = sync;
    sync();
    // (its beginning, in one line: a suggested block and Kurultay's mark are not of what is asked)
    const text = c.text.replace(/\s*(?:```|~~~|<sub>— Kurultay)[^]*$/, '') || c.text;
    return { c, done, why, el: h('div', { class: 'field mrans', 'data-comment': c.id }, h('label', { class: 'finrow' }, done, h('b', {}, `${c.n}.`), h('span', { class: 'mono', title: c.where }, h('bdi', {}, c.where)), h('span', { class: 'muted md' }, inlineEl(text))), why) };
  });
  const sends = q.commits ? `${plural(q.commits, 'commit')} ${q.commits === 1 ? 'goes' : 'go'} to ${q.branch}, the branch of ${q.label}. ` : `Nothing is pushed: only the answers go on ${q.label}. `;
  const ok = await ask(q.commits ? `Push and answer – ${q.label}` : `Answer – ${q.label}`, [
    h('p', { 'data-answers': '' }, `${sends}A comment that is done is answered with the commit; one that is not, with your reason.`),
    h('div', { class: 'finlist', role: 'group', 'aria-label': 'Comments' }, rows.map((r) => r.el)),
    q.files ? h('p', { class: 'muted' }, `${plural(q.files, 'file')} not committed: ${q.files === 1 ? 'it is' : 'they are'} not sent, and the work stays open.`) : null,
  ], { ok: q.commits ? 'Push and answer' : 'Answer' });
  if (!ok) return undefined;
  return rows.filter((r) => r.done.checked || r.why.value.trim()).map((r) => ({ id: r.c.id, done: r.done.checked, ...(r.done.checked ? {} : { why: r.why.value.trim() }) }));
}

/** Where a work is: open its folder (an IDE opens it from there), copy its path, a command window in it */
function folderButtons(f, tip) {
  return h('span', { class: 'btngroup', 'data-folder': f.path },
    h('button', { class: 'btn small', type: 'button', title: `${tip}\n${f.path}`, onclick: (e) => act(e.currentTarget, async () => { const r = await api.openFolder(f.path); if (!r.ok) throw new Error(r.error); }) }, f.kind === 'project' ? 'Folder' : 'Work tree'),
    h('button', { class: 'btn small icon', type: 'button', title: 'Copy its path', 'aria-label': 'Copy the path of the work', onclick: (e) => act(e.currentTarget, async () => { await api.copy(f.path); toast(`Copied: ${f.path}`); }) }, icon('copy')),
    h('button', { class: 'btn small icon', type: 'button', title: 'A command window in it', 'aria-label': 'A command window in the work', onclick: (e) => act(e.currentTarget, async () => { const r = await api.openTerminal(f.path); toast(r.ok ? `A command window opened in ${r.cwd}.` : `No command window: ${r.error}`, !r.ok); }) }, icon('terminal')));
}

/** a merge request's place in Review, by its address on the server */
const reviewOf = (url) => {
  const plain = (u) => String(u ?? '').replace(/[#?].*$/, '').replace(/\/+$/, '');
  const m = (S.reviews?.items ?? []).find((x) => plain(x.webUrl) === plain(url));
  return m ? `#/review/${encodeURIComponent(m.id)}` : '#/review';
};

/** Enter in a box of the question that is open presses its main button */
function okOnEnter(e) {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  document.querySelector('.modal.ask footer .btn.primary')?.click();
}

function issueScreen(key) {
  // the agent picked for the next run of this issue (none: the one of the settings)
  const pick = {};
  const title = h('h1', {}, '');
  // nothing above the middle but the issue's name: its buttons are in the right bar – what is about the work in git
  // (where it is, its merge request, Create merge request, Clean) on the Git tab, the rest (Run and its agent, the
  // queue, Open in Jira) on the Session tab. Each is kept as one node while it shows the same: drawn anew under the
  // pointer, a button loses the click
  const actions = h('div', { class: 'iacts', 'data-issue-part': 'actions', role: 'group', 'aria-label': 'The issue' });
  const work = h('div', { class: 'iacts', 'data-issue-part': 'work', role: 'group', 'aria-label': 'The work in git' });
  const logcol = h('section', { class: 'logcol', 'aria-label': 'Work log' });
  // a goal on top of the description: the running agent reads it at its next step
  const goalIn = h('input', { class: 'goalin', placeholder: 'Add a note for the agent – a clarification or an extra goal; it takes it at its next step …', 'aria-label': 'Add a note' });
  const goalBtn = h('button', { class: 'btn small primary', onclick: () => addGoal() }, 'Add note');
  // the model that works on it ('' or auto: Auto)
  let issueModel = '';
  const goalFiles = attachments(goalIn, { skills: () => issueSkills(key), model: () => issueModel });
  const goalBox = h('div', { class: 'goalbox withskill' }, goalFiles.el, goalFiles.plus, goalIn, goalBtn);
  goalFiles.dropOn(goalBox);
  goalIn.addEventListener('keydown', (e) => e.key === 'Enter' && void addGoal());
  async function addGoal() {
    if (!(await goalFiles.send(goalBtn, (text) => call('goals.add', { key, text })))) return;
    toast('The note is added.');
    await refresh();
  }
  const aside = h('aside', { class: 'details', 'aria-label': 'Issue', style: 'width:380px' });
  let conv;
  // Kurultay's own steps around the agent's work (fetch, work tree, commit, push, merge request): in the Git tab beside
  // the conversation (before there is one: in the middle, as the work log)
  const git = flowLog();
  git.el.setAttribute('aria-label', 'Git');
  git.el.classList.add('issuegit');
  // the middle: Kurultay's steps, the conversation (or that nothing ran yet), the note box – each part stays where it
  // is while the screen is read again (a part moved under the pointer loses the click: a note was not added)
  const body = h('div', { class: 'issueconv' }, logcol);
  const middle = h('div', { class: 'issuemid' }, body, goalBox);
  const el = h('main', { class: 'screen' },
    h('header', { class: 'issuehead' }, h('div', { class: 'titles' }, h('span', { class: 'mono', style: 'font-size:13px;color:var(--cyan)' }, key), title), h('span', { class: 'grow' })),
    h('div', { class: 'issuebody' }, middle, rightBar(aside)));
  /**
   * The conversation of the work in the middle, as in a project session (made once per conversation, and
   * per mode): Manual – you write to the agent and answer it; Auto – it works by itself, notes go in the box
   * under it. Kurultay's own steps (fetch, work tree, merge request) are above it.
   */
  function showConversation(sid, manual) {
    if (conv?.id !== sid || conv.manual !== manual) {
      const v = sessionScreen(sid, undefined, { embed: true, readOnly: !manual, issue: key });
      conv = { id: sid, manual, v };
    }
    goalBox.style.display = manual ? 'none' : '';
    if (body.firstChild !== conv.v.el) set(body, conv.v.el);
  }
  function showAuto() {
    goalBox.style.display = '';
    if (body.firstChild !== logcol) set(body, logcol);
  }
  let mention = '@kurultay';
  let gitLog;
  // what is attached to it in Jira: one node while it is the same (a small picture stays, a click on it is not lost)
  const attached = h('section', { 'data-issue-part': 'files' });
  const blind = h('div', { class: 'fwarn', role: 'status' });
  let attachedSig = '';
  let pictures = 0;
  function showAttached(list) {
    const sig = JSON.stringify(list);
    if (sig !== attachedSig) {
      attachedSig = sig;
      const parts = issueFiles(key, list, () => el.isConnected);
      pictures = list.filter((f) => f.picture).length;
      set(attached, h('h2', { class: 'cap' }, `ATTACHMENTS · ${list.length}`), parts, blind);
    }
    lookBlind();
  }
  const lookBlind = () => { blind.textContent = blindText(issueModel, pictures, true); };
  let partsSig = '';
  const refresh = oneAtATime(async () => {
    let d;
    const goals = (await call('goals.list', { key }).catch(() => ({ goals: [] }))).goals;
    try {
      d = await call('jira.issue', { key, own: true });
    } catch (e) {
      set(logcol, h('div', { class: 'empty' }, e.message));
      return;
    }
    mention = S.jira?.mention ?? mention;
    title.textContent = d.issue.summary;
    issueModel = d.model || d.settingsModel || '';
    goalFiles.look();
    showAttached(d.files);
    // Clean: the local copy of the repository goes (asked first); the branch and the merge request on the server stay
    // (Manual with you: Clean ends it first – not while the agent works)
    const clean = d.local && (!d.running || (d.manual && !d.busy))
      ? h('button', { class: 'btn small', title: 'Delete the local copy of the repository for this issue', onclick: (e) => act(e.currentTarget, async () => {
          const L = d.local;
          const items = [L.tree && `the work tree of ${key}`, ...(L.shared ? [] : [L.clone && 'the clone of the repository', L.project && "the repository's project folder: its skills, rules, index and architecture analysis"])].filter(Boolean);
          const sure = await ask(`Clean ${key}?`, [
            h('p', {}, 'This deletes on this computer:'),
            h('ul', {}, items.map((x) => h('li', {}, x))),
            L.own ? h('p', { class: 'muted' }, 'Your repository, your folder and the branch stay.') : L.shared ? h('p', { class: 'muted' }, 'Other issues still use this repository: its clone and project folder (skills, analysis) stay.') : null,
            h('p', { class: 'muted' }, 'Global skills, the branch and the merge request on the server stay. The issue can be run again from the start.'),
          ], { ok: 'Delete', danger: true });
          if (!sure) return;
          const r = await call('jira.clean', { key });
          const done = r.removed.length ? `Deleted: ${r.removed.length} folder${r.removed.length === 1 ? '' : 's'}.` : 'Nothing deleted.';
          toast(r.failed?.length ? `${done} Could not delete (a program may have a file open – close it and Clean again): ${r.failed.join('; ')}` : done);
          await refresh();
        }) }, 'Clean')
      : null;
    // the buttons are drawn again only when what they show changed: the work log changes many times a second
    // while an issue runs, and a button drawn anew under the pointer loses the click (Create merge request did)
    const sig = JSON.stringify([d.row.state, d.row.stopping, d.row.mr, d.mode, d.manual, d.busy, d.local, d.running, d.issue.url, d.row.conv, d.row.queued, d.folder, d.model, d.settingsModel]);
    const sameActions = sig === actions.dataset.sig && actions.childElementCount > 0;
    actions.dataset.sig = sig;
    // where the work is: open it (an IDE opens it from there), its path, a command window in it
    const where = () => d.folder ? folderButtons(d.folder, d.folder.kind === 'project' ? 'Your folder – the work is done in it (In project)' : 'The work tree of this issue – a full copy of the project: open it in your IDE to build and try the work while it is done') : null;
    if (!sameActions) {
      // Session tab: Run (Stop, Pause …) with its agent, the queue, the issue in Jira
      const running = d.row.state === 'running' || d.row.state === 'yours';
      const picker = ['assigned', 'waiting', 'paused', 'done', 'failed', 'nochange'].includes(d.row.state) && !(d.mode === 'manual' && d.row.conv) ? agentPicker('jira', pick) : null;
      set(actions,
        h('div', { class: 'iarow' }, jiraAction(d.row, refresh, () => pick.value), picker),
        picker ? h('div', { class: 'iarow' }, issueModelPicker(key, d)) : null,
        h('div', { class: 'iarow' }, running ? null : queueToggle(d.row, refresh), h('button', { class: 'btn small', onclick: () => api.openExternal(d.issue.url) }, 'Open in Jira')));
      // before the work has its conversation: where it is, its merge request, Clean
      const mrBtn = d.row.mr && d.row.state !== 'mr' && d.row.state !== 'merged' ? h('button', { class: 'btn small', onclick: () => api.openExternal(d.row.mr) }, 'Open merge request') : null;
      set(work, d.folder ? h('div', { class: 'iwhere' }, h('span', { class: 'mono iwpath', title: d.folder.path }, h('bdi', {}, d.folder.path)), where()) : null, mrBtn || clean ? h('div', { class: 'iarow' }, mrBtn, clean) : null);
    }
    if (d.session) showConversation(d.session, d.mode === 'manual');
    else showAuto();
    // before the agent starts (fetch, work tree) and after it (commit, push, merge request): Kurultay's own steps
    const own = d.log ? { ...d.log, stages: d.log.stages.filter((x) => x.id !== 'agent' && x.id !== 'project' && x.lines.length) } : undefined;
    git.update((gitLog = sameSteps(gitLog, own ?? { kind: 'jira', stages: [] })));
    git.el.style.display = own?.stages.length ? '' : 'none';
    // nothing ran yet: said in the middle; Kurultay's steps so far (no conversation yet): they are the middle
    const nothing = own?.stages.length ? '' : `Kurultay has not worked on this issue yet. ${d.row.state === 'running' ? 'It starts now…' : 'Run starts it.'}`;
    if (logcol.dataset.said !== nothing) {
      logcol.dataset.said = nothing;
      set(logcol, nothing ? h('div', { class: 'empty' }, nothing) : null);
    }
    // the issue's own sections: on top of the Session tab once the work has a conversation (Session and Git tabs, as
    // beside a project session); alone before it ran
    const inConv = !!conv && d.session === conv.id;
    // the mode of the work (Auto or Manual), on top of the Session tab
    const modeRow = d.mode ? h('div', { class: 'srow', 'data-issue-part': 'mode' }, h('span', {}, 'Mode'), h('span', { class: 'chip', 'data-mode-chip': d.mode, title: MODE_TIP[d.mode] }, d.mode === 'manual' ? 'Manual' : 'Auto')) : null;
    const issueParts = () => [
      h('section', {}, actions),
      // before the work has its conversation there is no Git tab: where the work is, here
      inConv || !work.childElementCount ? null : h('section', {}, h('h2', { class: 'cap' }, 'WORK'), work),
      modeRow,
      // why the last run failed (its fetch, work tree, commit, push or merge request): said here
      d.row.state === 'failed' ? h('div', { class: 'banner fail', 'data-issue-failed': '' }, h('span', {}, `Failed: ${d.row.detail}`)) : null,
      // Jira did not give it at the last look: what it said before is shown, and why
      d.error ? h('div', { class: 'banner warn', 'data-issue-error': '' }, h('span', {}, `Jira did not give the issue now${d.issue.status ? ' – this is what it said before' : ''}. ${d.error}`)) : null,
      h('section', { 'data-issue-part': 'description' }, h('h2', { class: 'cap' }, 'DESCRIPTION'), d.issue.description ? h('div', { class: 'desc md' }, blocksEl(parseJira(d.issue.description), mention)) : h('div', { class: 'desc' }, d.reading ? 'Jira is being asked for it …' : '(no description)'), h('span', { class: 'muted', style: 'font-size:12px' }, `status in Jira: ${d.issue.status || '?'}`)),
      d.files.length ? attached : null,
      goalsSection(goals, refresh),
      // with a conversation, its own card shows the plan (once, below)
      inConv ? null : todoSection(d.todos, d.todoOwner),
      h('section', { 'data-issue-part': 'details' }, h('h2', { class: 'cap' }, 'DETAILS'), d.details.map((x) => h('div', { class: 'kv' }, h('span', {}, x.k), h('span', {}, x.v)))),
      // Kurultay's own steps (fetch, work tree, commit, push, merge request) are not shown on the screen – their whole
      // log opens from here
      own?.stages.length ? h('div', { class: 'srow', 'data-issue-part': 'kurultay-log' }, h('span', {}, "Kurultay's log"), h('button', { class: 'linkbtn', type: 'button', title: 'Its own steps around the agent\'s work: fetch, work tree, commit, push, merge request', onclick: () => git.full() }, 'Open')) : null,
    ];
    // what the Git panel shows of it: where the work is, Clean, the comments waiting on its merge request
    // (Kurultay's own steps – fetch, work tree, commit, push – are not shown: their failures say themselves)
    const gitParts = () => ({ where: where(), more: clean ? [clean] : undefined, comments: d.row.comments });
    if (inConv) {
      if (aside.firstChild !== conv.v.aside) set(aside, conv.v.aside);
      // drawn again only when they show something else: the work's log changes many times a second (and the card is
      // drawn by its own screen when the session changes)
      const now = JSON.stringify([conv.id, conv.manual, goals, mention, !!own?.stages.length, { ...d, log: undefined, todos: undefined, row: [d.row.state, d.row.state === 'failed' ? d.row.detail : '', d.row.mr, d.row.comments] }]);
      if (now !== partsSig) {
        partsSig = now;
        conv.v.setExtras(issueParts, gitParts, d.workBranch, JSON.stringify([d.folder, d.local, d.running, d.manual, d.busy, d.row.comments]));
      }
    } else {
      partsSig = '';
      set(aside, h('div', { class: 'scard' }, barTop(h('h2', { class: 'cap' }, 'ISSUE')), ...issueParts()));
      // no conversation yet: Kurultay's steps are the middle
      if (own?.stages.length && git.el.parentElement !== logcol) set(logcol, git.el);
    }
  });
  void refresh();
  return {
    el,
    refresh: (topic, id, live) => {
      conv?.v.refresh(topic, id, live);
      return (topic === 'issue' && id === key) || topic === 'jira' || topic === 'goals' || topic === 'queue' ? refresh() : undefined;
    },
    status: () => {
      goalFiles.look();
      lookBlind();
      return conv?.v.status?.();
    },
  };
}

// ---------- notes (goals in the code: what the user adds to an issue) ----------

const GOAL_STATE = { waiting: ['Waiting', 's-waiting'], 'in-use': ['In use', 's-running'], done: ['Done', 's-mr'] };

/** A note for an issue (+ Add note on its row in Jira): asked in a small window. */
async function addGoalDialog(key) {
  const text = h('textarea', { class: 'inp area', rows: '4', 'aria-label': 'Note', placeholder: 'A clarification, or what should be done too …' });
  let model = '';
  const box = noteBox(text, () => issueSkills(key), () => model);
  void call('jira.place', { key }).then((p) => { model = p.model; box.files.look(); }).catch(() => undefined);
  const ok = await ask('Add a note', h('div', { style: 'display:flex;flex-direction:column;gap:10px' },
    h('p', { class: 'muted', style: 'margin:0' }, 'A clarification or an extra goal on top of the description. The agent takes it at its next step when the issue is running; otherwise when it runs.'),
    h('b', { class: 'mono' }, key), box.el), { ok: 'Add note', focus: text, go: (btn) => box.files.send(btn, (t) => call('goals.add', { key, text: t }), { here: true }) });
  if (!ok) return false;
  toast('The note is added.');
  return true;
}

/** The goals of an issue in its side bar: delete, except the one the agent works on. */
function goalsSection(goals, after) {
  return h('section', {}, h('h2', { class: 'cap' }, `NOTES · ${goals.length}`),
    goals.length ? goals.map((g) => goalRow(g, after)) : h('span', { class: 'muted', style: 'font-size:12px' }, 'No note yet – write one under the work log.'));
}

function goalRow(g, after) {
  const locked = g.state === 'in-use' && g.running;
  const st = GOAL_STATE[g.state] ?? GOAL_STATE.waiting;
  const del = h('button', { class: 'iconbtn', title: locked ? 'The agent is working on it – it can be deleted when the work ends' : 'Delete the note', 'aria-label': locked ? 'In use – cannot delete' : `Delete note ${titleOf(g.text).slice(0, 40)}`, disabled: locked, onclick: (e) => act(e.currentTarget, async () => { await call('goals.remove', { id: g.id }); await after?.(); }) }, icon('x'));
  return h('div', { class: 'goal', 'data-goal': g.state }, h('span', { class: `pill ${st[1]}` }, h('i'), st[0]), h('span', { class: 'gt' }, wordsOf(g.text), filesRow(g.text)), del);
}

// ---------- ask: questions with no project ----------

function askScreen(id) {
  const titleEl = h('h1', {}, id ? '' : 'New question');
  const turns = h('div', { class: 'turns' });
  const input = h('textarea', { rows: '2', placeholder: 'Ask anything – no project needed …', 'aria-label': 'Question' });
  const sendBtn = h('button', { class: 'send', 'aria-label': 'Send', onclick: () => send() }, icon('send'));
  // the answer is on its way: Stop ends it, and what came of it stays
  const stopAsk = stopBtn(false, async () => {
    await call('ask.stop', { id });
    await refresh();
  }, { style: 'display:none', title: 'Stop the answer – what came of it stays' });
  let chosen = '';
  // Auto: the best model; or one picked here (kept with the question)
  const modelBtn = h('select', { class: 'modelsel', 'aria-label': 'Model', onchange: () => { chosen = modelBtn.value; files.look(); } }, h('option', { value: '' }, 'Model: Auto'));
  call('models.list').then((d) => {
    add(modelBtn, d.models.map((m) => h('option', { value: m.name }, `Model: ${m.name}`)));
    modelBtn.value = chosen;
  }).catch(() => undefined);
  const files = attachments(input, { model: () => chosen });
  const composer = h('div', { class: 'composer' }, files.el, input, h('div', { class: 'row' }, files.plus, h('span', { class: 'muted hint', style: 'font-size:12px' }, `${sendHint()} · the answer comes from the model only`), h('span', { class: 'grow' }), modelBtn, stopAsk, sendBtn));
  input.addEventListener('keydown', (e) => {
    if (isSendKey(e)) {
      e.preventDefault();
      void send();
    }
  });
  const del = id ? h('button', { class: 'btn small danger', onclick: (e) => act(e.currentTarget, async () => {
    if (!(await ask('Delete the question?', h('p', {}, 'The question and its answers are deleted.'), { ok: 'Delete', danger: true }))) return;
    await call('ask.remove', { id });
    // (not when the person went to another screen meanwhile)
    if (here()) location.hash = '#/ask';
  }) }, 'Delete') : null;
  const el = h('main', { class: 'screen' },
    h('header', { class: 'sessionhead' }, h('div', { class: 'titles' }, titleEl), h('span', { class: 'muted', style: 'font-size:12px' }, 'no project · nothing is read or changed'), del),
    h('section', { class: `conv${id ? '' : ' fresh'}`, 'aria-label': 'Questions and answers' }, turns, h('div', { class: 'box' }, composer)));
  files.dropOn(el.lastChild, composer);
  const ASK = input.placeholder;
  let askRunning = false;
  /** the box is closed while the models are tested, the button also while an answer comes */
  function gate() {
    input.disabled = testingNow();
    input.placeholder = testingNow() ? WAIT_TEST : ASK;
    sendBtn.disabled = askRunning || testingNow();
    stopAsk.style.display = askRunning ? '' : 'none';
    files.look();
  }
  const here = stillHere(el);
  async function send() {
    const sent = await files.send(sendBtn, (text) => call('ask.send', { id, text, model: chosen }));
    if (!sent) return;
    if (id) await refresh();
    // (not when the person went to another screen while a file was read)
    else if (here()) location.hash = `#/ask/${encodeURIComponent(sent.done.id)}`;
  }
  // (one at a time: a look that began while the answer was on its way would draw "Thinking …" over the whole one)
  const refresh = oneAtATime(async () => {
    if (!id) {
      set(turns, h('div', { class: 'welcome' }, h('h2', {}, 'Ask ', h('span', { class: 'brandtext' }, 'anything')), h('div', { class: 'ask' }, 'A question with no project'), h('div', { class: 'more' }, 'The model answers from what it knows – no project is read and nothing is changed. Questions about a project go in its session, with Ask.')));
      return;
    }
    let t;
    try {
      t = await call('ask.get', { id });
    } catch (e) {
      set(turns, h('div', { class: 'empty' }, e.message));
      return;
    }
    titleEl.textContent = t.title;
    chosen = t.model ?? '';
    modelBtn.value = chosen;
    askRunning = !!t.running;
    gate();
    // the answer being written: as it comes (Thinking … until its first words)
    const so = t.running ? await call('ask.stream', { id }).catch(() => ({})) : {};
    const last = t.turns.at(-1);
    if (so.text && last && so.at === last.at) askStream = { at: so.at, text: so.text };
    set(turns, t.turns.map((x, i) => h('div', { class: 'turn', 'data-at': x.at },
      saidEl(x.q, 'bubble md'),
      x.model || x.ms ? h('div', { class: 'meta' }, x.model ? h('span', { class: 'mode', title: x.model }, modelLabel(x.model)) : null, x.ms ? `${Math.round(x.ms / 100) / 10} s` : null) : null,
      x.note ? h('div', { class: 'fwarn' }, x.note) : null,
      x.a ? renderAnswer(x.a) : null,
      x.error === 'stopped by you' ? h('div', { class: 'muted', 'data-ask-stopped': '' }, x.a ? 'Stopped by you – this is what had come of the answer.' : 'Stopped by you.')
        : x.error ? h('div', { class: 'banner fail' }, x.error) : x.a ? null : t.running && i === t.turns.length - 1 ? h('div', { 'data-ask-live': '' }, askStream?.at === x.at ? null : h('div', { class: 'reading' }, mark('running', 'thinking'), 'Thinking …')) : null)));
    const live = turns.querySelector('[data-ask-live]:empty');
    if (live) streamInto(live, askStream.text);
    turns.scrollTop = turns.scrollHeight;
  });
  // the answer so far of the question being answered (kept: a read that began before the last piece does not take it back)
  let askStream;
  const streamAsk = oneAtATime(async () => {
    if (!id || !askRunning) return;
    const so = await call('ask.stream', { id }).catch(() => ({}));
    if (!so.text) return;
    if (askStream?.at === so.at && askStream.text.length > so.text.length && askStream.text.startsWith(so.text)) return;
    askStream = { at: so.at, text: so.text };
    const place = turns.querySelector('.turn:last-child [data-ask-live]');
    if (!place || place.parentElement?.dataset.at !== so.at) return;
    const atEnd = turns.scrollHeight - turns.scrollTop - turns.clientHeight < 40;
    streamInto(place, so.text);
    if (atEnd) turns.scrollTop = turns.scrollHeight;
  });
  gate();
  void refresh();
  return { el, refresh: (topic, cid) => (topic === 'ask' && (!cid || cid === id) ? refresh() : topic === 'ask-stream' && cid === id ? streamAsk() : undefined), status: gate, focus: () => input.focus() };
}

// ---------- settings ----------

function testPanel(title, run) {
  const summary = h('span', { class: 'muted', style: 'font-size:12px' }, 'not tested yet');
  const rows = h('div');
  const btn = h('button', { class: 'btn small primary', onclick: (e) => act(e.currentTarget, run) }, 'Test');
  function show(r) {
    if (!r) return;
    const n = (st) => r.rows.filter((x) => x.st === st).length;
    set(summary, 'tested ', since(r.at), ` · ${n('ok')} passed${n('warn') ? ` · ${n('warn')} warning` : ''}${n('fail') ? ` · ${n('fail')} failed` : ''}`);
    set(rows, ...r.rows.map((x) => h('div', { class: 'r', 'data-st': x.st }, h('span', { class: `sym ${x.st}`, 'aria-hidden': 'true' }, { ok: '✓', warn: '!', fail: '✕' }[x.st]), h('span', { class: 'lbl' }, x.label, h('span', { class: 'sr' }, ` – ${{ ok: 'passed', warn: 'warning', fail: 'failed' }[x.st]}`)), h('span', { class: 'det' }, x.detail))));
  }
  return { el: h('div', { class: 'testpanel' }, h('div', { class: 'hd' }, h('b', {}, title), summary, btn), rows), show, runs: () => { summary.textContent = 'testing…'; } };
}

/**
 * The state of a connection, under its address: "Connected", or why not. It is asked when its tab opens and when what it
 * is made with changes (its address, its key). `isSet`: something of it is entered; `panel`: its test with every step.
 */
function connection(kind, isSet, panel) {
  const el = h('div', { class: 'connstate', role: 'status', 'data-connection': kind });
  let asked = 0;
  const say = (st, text) => {
    el.dataset.state = st;
    el.textContent = text;
  };
  function show(r) {
    const bad = r.rows.find((x) => x.st === 'fail');
    // (a server that says one thing only: what it lacks)
    const lacks = r.rows.length === 1 && r.rows[0].st === 'warn' ? ` – ${r.rows[0].detail}` : '';
    say(bad ? 'fail' : 'ok', bad ? `Not connected – ${bad.detail.replace(/^Not connected – /, '')}` : `Connected${lacks}`);
    panel?.show(r);
  }
  /** asked now; `always`: also with nothing entered (its Test button: what is missing is said); `again`: what it was stays there until the answer */
  async function check({ always = false, again = false } = {}) {
    const mine = ++asked;
    if (!isSet() && !always) return say('', '');
    if (!again || !el.textContent) {
      say('asks', 'checking …');
      panel?.runs();
    }
    try {
      const r = await call(`test.${kind}`);
      // (changed again meanwhile: the answer to that one is on its way)
      if (mine === asked) show(r);
    } catch (e) {
      if (mine === asked) show({ at: new Date().toISOString(), rows: [{ st: 'fail', label: 'Test', detail: e.message }] });
    }
  }
  return { el, check, isSet };
}

/** Under a setting: why its value cannot be stored (nothing: it can). */
function reasonUnder(row) {
  const el = h('span', { class: 'wrong', role: 'alert' });
  return (why) => {
    el.textContent = why ?? '';
    if (why) row.append(el);
    else el.remove();
  };
}

/**
 * What a save changes on the screen waits for the end of the press that left the field: a button that moved away under
 * the pointer (a banner went, a reason came) would not get its click.
 */
let pointerDown = false;
for (const [type, down] of [['pointerdown', true], ['pointerup', false], ['pointercancel', false]]) window.addEventListener(type, () => { pointerDown = down; }, true);
const pressEnded = async () => {
  while (pointerDown) await new Promise((r) => window.setTimeout(r, 20));
};

/** What the access fields mean (they are kept in config.json). */
const ACCESS_HELP = {
  baseUrl: { help: 'The address of your model server – anything that speaks the OpenAI API: vLLM, llama.cpp server, Ollama, LM Studio, TGI, LiteLLM…', values: 'A URL ending in /v1, e.g. http://10.0.0.5:8000/v1.', file: 'config.json: baseUrl' },
  apiKey: { help: 'The key the model server asks for, if any.', values: 'Any text. Empty: no key ("none"). ${ENV_VAR} takes it from an environment variable.', file: 'config.json: apiKey' },
  helperUrl: { help: 'A second, small server only for the light work: file summaries, branch names, turning prose into tool calls. Keeps the big models free for coding.', values: 'A URL ending in /v1. Empty: the main server does everything.', file: 'config.json: helper.baseUrl' },
  helperModels: { help: 'The small models of the helper server.', values: 'Model names as that server lists them, comma separated.', file: 'config.json: helper.models' },
  models: { help: 'The models Kurultay uses. The first one is the main model, the others are backups the agent moves to when it stops answering.', values: 'Model names exactly as the server lists them (GET /v1/models). An empty list uses every model the server reports. Per-model settings (own key, context window, roles…) are written in config.json – see the README.', file: 'config.json: models' },
  jiraUrl: { help: 'Your Jira: Server / Data Center or Cloud.', values: 'A URL, e.g. https://jira.company.local or https://company.atlassian.net.', file: 'config.json: jira.url' },
  jiraToken: { help: 'How Kurultay signs in to Jira. It reads the issues assigned to you and writes comments with it.', values: 'Server / Data Center: a personal access token (Profile › Personal Access Tokens). Cloud: an API token, with your e-mail as user name.', file: 'config.json: jira.token' },
  jiraUser: { help: 'Needed for Jira Cloud (your e-mail) or for a password login instead of a token.', values: 'An e-mail address or user name. Empty with a personal access token.', file: 'config.json: jira.username' },
  jiraMention: { help: 'The word that marks a request in a comment on an issue handed to Kurultay: the comment asks for more on the same issue. Issues are handed over with Run or the queue on the Jira screen.', values: 'Any word, e.g. @kurultay (the default). Type it as plain text in Jira – not with the user picker.', file: 'config.json: jira.mention' },
  gitUrl: { help: 'The address of your GitLab server. The review reads its merge requests, "Test GitLab" checks it with the token. Run and Queue on a Jira issue list its repositories.', values: 'A URL: https://gitlab.company.local, or https://server/gitlab when GitLab runs under a path.', file: 'config.json: gitlab.url' },
  azureUrl: { help: 'The address of your Azure DevOps collection. The review reads the active pull requests of its projects, "Test Azure DevOps" checks it with the token. Run and Queue on a Jira issue list its repositories.', values: 'A URL: https://server/tfs/DefaultCollection (Azure DevOps Server 2022 and later), or https://dev.azure.com/organization.', file: 'config.json: azure.url' },
  azureToken: { help: 'Used to clone and push, to open the pull request, to follow its build and its comments. Setting it makes Azure DevOps the git server Kurultay uses.', values: 'A personal access token with Code (read & write); Build (read) to follow the builds. The environment variable AZURE_TOKEN takes its place.', file: 'config.json: azure.token' },
  gitToken: { help: 'Used to clone and push, to open the merge request and to follow its pipeline.', values: 'A GitLab personal or project access token with scope api (read_api is enough to follow pipelines). Empty: git with your own login, merge requests through push options, no pipeline following.', file: 'config.json: gitlab.token' },
};

// one tooltip for the whole window, placed next to the ⓘ it belongs to (never cut off by a card)
let tipEl;
function showTip(anchor, body) {
  tipEl ??= document.body.appendChild(h('div', { class: 'tip', role: 'tooltip', id: 'tip' }));
  set(tipEl, body);
  tipEl.style.display = 'block';
  const r = anchor.getBoundingClientRect();
  const w = tipEl.offsetWidth;
  const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left - 12));
  const below = r.bottom + 8 + tipEl.offsetHeight < window.innerHeight;
  tipEl.style.left = `${left}px`;
  tipEl.style.top = `${below ? r.bottom + 8 : Math.max(8, r.top - tipEl.offsetHeight - 8)}px`;
  anchor.setAttribute('aria-describedby', 'tip');
}
function hideTip(anchor) {
  if (tipEl) tipEl.style.display = 'none';
  anchor?.removeAttribute('aria-describedby');
}

/** The ⓘ of a field: what it means, what can be written in it, its default and where it is kept. */
function info(label, d) {
  const body = () => h('div', {},
    h('b', {}, label),
    h('p', {}, d.help),
    d.options?.length ? h('ul', {}, d.options.map((o) => h('li', {}, h('code', {}, o.value), ' – ', o.help))) : null,
    d.values ? h('p', {}, h('span', { class: 'k' }, 'Values: '), d.values) : null,
    d.def !== undefined ? h('p', {}, h('span', { class: 'k' }, 'Default: '), d.def) : null,
    h('p', { class: 'file' }, d.file));
  // named "Explain" (its field's name is its description): a label search never finds it instead of the field
  const btn = h('button', { type: 'button', class: 'info', 'aria-label': 'Explain', 'data-about': label, title: '' }, 'i');
  btn.addEventListener('mouseenter', () => showTip(btn, body()));
  btn.addEventListener('focus', () => showTip(btn, body()));
  btn.addEventListener('mouseleave', () => hideTip(btn));
  btn.addEventListener('blur', () => hideTip(btn));
  btn.addEventListener('click', (e) => e.preventDefault());
  btn.addEventListener('keydown', (e) => e.key === 'Escape' && hideTip(btn));
  return btn;
}

/** a setting's name shows its explanation when the pointer is on it (the i beside it too) */
function tipOnHover(label, btn) {
  label.addEventListener('mouseenter', () => btn.dispatchEvent(new window.Event('mouseenter')));
  label.addEventListener('mouseleave', () => btn.dispatchEvent(new window.Event('mouseleave')));
  return label;
}

/** A default as people read it, in the screen's unit. */
function shownDefault(d) {
  const v = d.default;
  if (d.type === 'number') {
    const n = d.scale ? v / d.scale : v;
    return `${n}${d.unit ? ` ${d.unit}` : ''}`;
  }
  if (d.type === 'boolean') return v ? 'On' : 'Off';
  if (d.type === 'list') return v.length ? v.join(', ') : '(none)';
  if (d.type === 'json') return Object.keys(v).length ? JSON.stringify(v) : '{} (none)';
  if (d.type === 'text') return v === '' ? '(empty – not set)' : v;
  if (d.type === 'enum') return d.options?.find((o) => o.value === v)?.label ?? String(v);
  return String(v);
}

/** The control of one setting; get() gives its value in the screen's unit. */
function settingControl(d) {
  const id = `set-${d.path.replace(/\W/g, '-')}`;
  let input;
  let get;
  if (d.type === 'boolean') {
    input = h('input', { type: 'checkbox', id, class: 'switch', role: 'switch' });
    get = () => input.checked;
  } else if (d.type === 'enum') {
    input = h('select', { id, class: 'inp' }, d.options.map((o) => h('option', { value: o.value }, o.label)), h('option', { value: 'custom', hidden: true }, 'custom (settings.json)'));
    get = () => input.value;
  } else if (d.type === 'list' || d.type === 'json') {
    input = h('textarea', { id, class: 'inp area mono', spellcheck: 'false', rows: d.type === 'json' ? '4' : '3', placeholder: d.example ?? (d.type === 'list' ? 'one per line' : '{}') });
    get = () => (d.type === 'list' ? input.value.split('\n') : input.value);
  } else if (d.type === 'number') {
    input = h('input', { type: 'number', id, class: 'inp num', step: String(d.step ?? 'any'), ...(d.min !== undefined ? { min: String(d.min) } : {}), ...(d.max !== undefined ? { max: String(d.max) } : {}) });
    get = () => (input.value === '' ? '' : Number(input.value));
  } else {
    input = h('input', { id, class: 'inp', spellcheck: 'false', placeholder: d.example ? `e.g. ${d.example}` : '' });
    get = () => input.value;
  }
  const put = (v) => {
    if (d.type === 'boolean') input.checked = !!v;
    else if (d.type === 'list') input.value = (v ?? []).join('\n');
    else input.value = v ?? '';
  };
  // the value as stored, to tell an edited field from an untouched one
  const norm = (v) => (d.type === 'list' ? JSON.stringify((Array.isArray(v) ? v : String(v ?? '').split('\n')).map((x) => String(x).trim()).filter(Boolean)) : d.type === 'json' ? String(v ?? '').replace(/\s+/g, '') : d.type === 'number' ? String(v === '' ? '' : Number(v)) : String(v ?? '').trim());
  let initial;
  const saved = (v) => (initial = norm(v));
  const changed = () => norm(get()) !== initial;
  const tip = info(d.label, { ...d, def: shownDefault(d), file: `settings.json: ${d.path}` });
  const row = h('div', { class: `setrow t-${d.type}`, 'data-path': d.path },
    // the unit is part of the name ("Stop following after (min)"): the boxes stay in one line on the right
    tipOnHover(h('label', { for: id }, d.unit ? `${d.label} (${d.unit})` : d.label), tip),
    tip,
    h('span', { class: 'ctl' }, input));
  return { row, input, get, put, saved, changed, d, wrong: reasonUnder(row) };
}

/**
 * Settings › Agents › Agent Core: every setting of each agent, from the schema of its
 * version – a tab per agent, the settings in the agent's own groups, each with its ⓘ;
 * what Kurultay decides is locked with the reason. Saved in settings.json (agentCore.<agent>), each when its field is
 * left; `say` tells the screen that something was saved, or that it was not.
 */
function agentCore(say) {
  const tabs = h('div', { class: 'tabs coretabs', role: 'tablist', 'aria-label': 'Agent Core' });
  const panel = h('div', { class: 'corepanel', role: 'tabpanel' });
  let current = 'opencode';
  const el = h('section', { class: 'card', 'aria-label': 'Agent Core', style: 'display:flex;flex-direction:column;gap:12px' },
    h('div', { style: 'display:flex;align-items:baseline;gap:10px;flex-wrap:wrap' }, h('h2', { style: 'margin:0;font-size:14px;font-weight:600;color:var(--text)' }, 'Agent Core'), h('span', { class: 'muted', style: 'font-size:12px' }, "Each agent's own settings – used the next time it starts.")),
    tabs, panel);
  const control = (d, agent) => {
    const id = `core-${agent}-${d.key.replace(/\W/g, '-')}`;
    const disabled = !!d.locked;
    let input;
    let get;
    if (d.type === 'boolean') {
      input = h('select', { id, class: 'inp', disabled }, h('option', { value: '' }, `default${d.default !== undefined ? ` (${d.default})` : ''}`), h('option', { value: 'true' }, 'On'), h('option', { value: 'false' }, 'Off'));
      get = () => (input.value === '' ? null : input.value === 'true');
    } else if (d.type === 'enum') {
      input = h('select', { id, class: 'inp', disabled }, h('option', { value: '' }, `default${d.default !== undefined ? ` (${d.default})` : ''}`), (d.options ?? []).map((o) => h('option', { value: o }, o)));
      get = () => (input.value === '' ? null : input.value);
    } else if (d.type === 'list' || d.type === 'json') {
      input = h('textarea', { id, class: 'inp area mono', rows: '2', spellcheck: 'false', disabled, placeholder: d.type === 'list' ? 'one per line – empty: the default' : 'JSON – empty: the default' });
      get = () => (input.value.trim() === '' ? null : d.type === 'list' ? input.value.split('\n') : input.value);
    } else {
      input = h('input', { id, class: `inp${d.type === 'number' ? ' num' : ''}`, type: d.type === 'number' ? 'number' : 'text', spellcheck: 'false', disabled, placeholder: d.default !== undefined ? `default: ${d.default}` : 'empty: the default' });
      get = () => (input.value.trim() === '' ? null : d.type === 'number' ? Number(input.value) : input.value);
    }
    const put = (v) => {
      if (v === undefined || v === null) input.value = '';
      else if (d.type === 'list') input.value = (Array.isArray(v) ? v : [v]).join('\n');
      else if (d.type === 'json') input.value = JSON.stringify(v, null, 2);
      else input.value = String(v);
    };
    put(d.value);
    const label = d.label ?? d.key;
    const tip = info(label, { help: d.description || `${core.title} ${core.version} gives no description for this setting.`, values: d.options?.length ? `${d.values ? `${d.values} – ` : ''}one of ${d.options.join(', ')}` : d.values ?? { boolean: 'On or off.', number: 'A number.', text: 'A text.', list: 'One per line.', json: 'JSON, as the agent\'s own settings file has it.' }[d.type], def: d.default !== undefined ? String(d.default) : undefined, file: `settings.json: agentCore.${agent} › "${d.key}"` });
    const row = h('div', { class: 'setrow corerow', 'data-key': d.key },
      tipOnHover(h('label', { for: id }, label), tip), tip,
      h('span', { class: 'ctl' }, input));
    const wrong = reasonUnder(row);
    input.addEventListener('change', () => void say.saves(call('agents.core.save', { id: agent, values: { [d.key]: get() } }).then(async (r) => {
      await pressEnded();
      wrong(r.problems.join('; '));
      if (current === agent) counted(r);
      say.said(r.said);
    })));
    return { row, d };
  };
  // what is changed, beside each group and the agent's name: said again after each save
  let counted = () => undefined;
  let core = {};
  async function show(id) {
    current = id;
    for (const b of tabs.children) b.setAttribute('aria-selected', String(b.dataset.agent === id));
    const read = await call('agents.core', { id });
    if (current !== id) return;
    core = read;
    // what Kurultay decides (the gateway, ACP, the closed network, no self-update …) cannot be changed: not listed
    const fixed = core.fields.filter((d) => d.locked);
    const rows = core.fields.filter((d) => !d.locked).map((d) => control(d, id));
    const groups = new Map();
    for (const r of rows) (groups.get(r.d.group) ?? groups.set(r.d.group, []).get(r.d.group)).push(r);
    const search = h('input', { class: 'inp', type: 'search', 'aria-label': `Find a setting of ${core.title}`, placeholder: `Find a setting of ${core.title} – ${rows.length} settings`, style: 'flex:1;min-width:220px' });
    const sums = new Map();
    const boxes = [...groups].map(([g, list]) => h('details', { class: 'coregroup', 'data-group': g }, h('summary', {}, h('b', {}, g), sums.set(g, h('span', { class: 'muted' })).get(g)), list.map((r) => r.row)));
    search.addEventListener('input', () => {
      const q = search.value.trim().toLowerCase();
      for (const r of rows) r.row.hidden = !!q && !`${r.d.key} ${r.d.label ?? ''} ${r.d.description ?? ''}`.toLowerCase().includes(q);
      for (const b of boxes) {
        const any = [...b.querySelectorAll('.corerow')].some((x) => !x.hidden);
        b.hidden = !any;
        b.open = !!q && any;
      }
    });
    const kept = fixed.length ? h('span', { class: 'corefixed' }, `${plural(fixed.length, 'setting')} set by Kurultay`) : null;
    if (kept) tipOnHover(kept, kept.appendChild(info('Set by Kurultay', { help: `Not listed: Kurultay sets them for ${core.title} and they cannot be changed here. ${[...new Set(fixed.map((d) => d.locked))].join(' ')}`, file: `${core.title} ${core.version} · read from ${core.source || 'its package'}` })));
    const named = h('span');
    const status = h('span', { class: 'muted', style: 'font-size:12px;flex:1;min-width:200px;display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap' }, named, kept ? ' · ' : null, kept);
    const reset = h('button', { class: 'btn small', onclick: (e) => act(e.currentTarget, async () => {
      if (!(await ask(`Reset ${core.title}?`, `Its ${plural(core.changed, 'setting')} you changed ${core.changed === 1 ? 'goes' : 'go'} back to ${core.title}'s defaults.`, { ok: 'Reset', danger: true }))) return;
      say.said((await call('agents.core.reset', { id })).said);
      toast(`${core.title}: back to its defaults.`);
      await show(id);
    }) }, 'Reset to defaults');
    counted = (c) => {
      core = c;
      const set = new Set(c.fields.filter((d) => d.value !== undefined).map((d) => d.key));
      for (const [g, list] of groups) {
        const n = list.filter((r) => set.has(r.d.key)).length;
        sums.get(g).textContent = ` · ${list.length}${n ? ` · ${n} changed` : ''}`;
      }
      named.textContent = `${c.title} ${c.version}${c.changed ? ` · ${plural(c.changed, 'setting')} changed` : ''}`;
      reset.style.display = c.changed ? '' : 'none';
    };
    counted(core);
    set(panel,
      h('div', { style: 'display:flex;flex-wrap:wrap;align-items:center;gap:10px' }, status,
        h('button', { class: 'btn small', onclick: () => showLaunch(id) }, 'What it starts with'),
        reset),
      h('div', { style: 'display:flex;gap:10px' }, search),
      h('div', { class: 'coregroups' }, boxes));
  }
  async function showLaunch(id) {
    const l = await call('agents.core.launch', { id });
    const body = h('div', { class: 'corelaunch' },
      h('p', { class: 'muted' }, `What Kurultay starts ${core.title} with, with your settings – the gateway's address and the key of a run are filled in when it starts.`),
      h('h3', {}, 'Options'), h('pre', { class: 'mono' }, l.args.join(' ') || '(none)'),
      ...l.files.flatMap((f) => [h('h3', {}, f.name), h('pre', { class: 'mono' }, f.text)]),
      h('h3', {}, 'Environment'), h('pre', { class: 'mono' }, l.env.map(([k, v]) => `${k}=${v}`).join('\n')));
    await ask(`What ${core.title} starts with`, body, { ok: 'Close', cancel: 'Close' });
  }
  void agentsList().then((list) => {
    set(tabs, ...list.map((a) => h('button', { type: 'button', role: 'tab', 'data-agent': a.id, 'aria-selected': String(a.id === current), onclick: () => act(null, () => show(a.id)) }, a.title)));
    return show(current);
  }).catch((e) => toast(e.message, true));
  return { el };
}

function settingsScreen(tabArg) {
  // the GitLab tab of an earlier version is the Git tab now
  if (tabArg === 'gitlab' || tabArg === 'azure') tabArg = 'git';
  let tab = ['models', 'agents', 'jira', 'git', 'editor', 'general'].includes(tabArg) ? tabArg : 'models';
  let view;
  const TAB_NAMES = { models: 'Models', agents: 'Agents', jira: 'Jira', git: 'Git', editor: 'Editor', general: 'General' };
  const titleEl = h('h1', {}, 'Settings');
  const banner = h('div');
  const panes = {};
  // what could not be saved is said here; of what is saved nothing is said
  const note = h('span', { class: 'savenote', role: 'status' });
  const el = h('main', { class: 'screen' }, h('div', { class: 'page' },
    h('header', { class: 'pagehead' }, h('div', { class: 'titles' }, titleEl, h('span', { class: 'muted', style: 'font-size:12px' }, 'Access in ~/.kurultay/config.json · everything with a default in ~/.kurultay/settings.json')), note),
    banner, h('div', { class: 'panes' })));
  const paneHost = el.querySelector('.panes');
  // (closed until the fields hold what is stored)
  paneHost.inert = true;
  el.addEventListener('input', () => { note.textContent = ''; });

  const f = (label, input, help) => h('label', { class: 'field' }, h('span', { class: 'flabel' }, h('span', {}, label), help ? info(label, ACCESS_HELP[help]) : null), input);
  /** an address, with the state of its connection under it */
  const fc = (kind, ...field) => h('div', { class: 'conncell' }, f(...field), conns[kind].el);
  // the settings of settings.json, by tab and card; filled with the values when they come
  const controls = [];
  const cards = (tabName) => {
    const sections = new Map();
    for (const c of controls.filter((x) => x.d.tab === tabName)) (sections.get(c.d.section) ?? sections.set(c.d.section, []).get(c.d.section)).push(c);
    return [...sections].map(([title, list]) => h('section', { class: 'card setcard', 'data-section': title }, h('h2', {}, title), list.map((c) => c.row)));
  };
  const tabFields = { models: h('div', { class: 'setgrid' }), agents: h('div', { class: 'setgrid' }), jira: h('div', { class: 'setgrid' }), gitlab: h('div', { class: 'setgrid' }), general: h('div', { class: 'setgrid' }) };
  const inp = (attrs = {}) => h('input', { class: 'inp', spellcheck: 'false', ...attrs });
  // --- the connections, each with its state under its fields
  const some = (...inputs) => inputs.some((i) => i.value.trim());
  const panelOf = (get) => ({ show: (x) => get().show(x), runs: () => get().runs() });
  const conns = {
    server: connection('server', () => some(baseUrl)),
    helper: connection('helper', () => some(helperUrl)),
    jira: connection('jira', () => some(jUrl, jToken), panelOf(() => jiraTest)),
    gitlab: connection('gitlab', () => some(gUrl, gToken), panelOf(() => gitTest)),
    azure: connection('azure', () => some(aUrl, aToken), panelOf(() => azureTest)),
  };
  // what each is made with: another one is asked at once (a server's address that is none keeps the other one from being asked, too)
  const MADE_WITH = { server: ['baseUrl', 'apiKey', 'helper.baseUrl'], helper: ['helper.baseUrl', 'baseUrl'], jira: ['jira.url', 'jira.token', 'jira.username'], gitlab: ['gitlab.url', 'gitlab.token'], azure: ['azure.url', 'azure.token'] };
  // … and when its tab is opened
  function look() {
    if (view) for (const k of { models: ['server', 'helper'], jira: ['jira'], git: [gitSub] }[tab] ?? []) void conns[k].check({ again: true });
  }
  const retest = async (kind) => {
    await flush();
    await conns[kind].check({ always: true });
  };
  // --- models
  const baseUrl = inp({ placeholder: 'http://10.0.0.5:8000/v1' });
  const apiKey = inp({ type: 'password', placeholder: 'none' });
  const helperUrl = inp({ placeholder: 'optional – e.g. http://127.0.0.1:8080/v1' });
  const helperModels = inp({ placeholder: 'small model names, comma separated' });
  const names = h('div', { class: 'modelnames' });
  const addName = (v = '', alias = '') => {
    const i = inp({ value: v, placeholder: 'model name as the server lists it', 'aria-label': 'Model name', class: 'inp mname' });
    // a short name the app shows for it (the sidebar, the model menus); the server is asked by the name on the left
    const a = inp({ value: alias, placeholder: 'short name (optional)', 'aria-label': 'Short name', class: 'inp malias', title: 'What Kurultay shows for this model – the server is always asked by its own name' });
    const r = h('div', { class: 'r' }, i, a, h('button', { class: 'iconbtn', 'aria-label': 'Remove model', title: 'Remove', onclick: () => {
      r.remove();
      modelsChanged();
    } }, icon('x')));
    for (const x of [i, a]) x.addEventListener('change', modelsChanged);
    names.append(r);
    return i;
  };
  const grid = h('div', { class: 'modelgrid' });
  const progress = h('span', { class: 'muted', style: 'font-size:12px' });
  const quick = h('button', { class: 'btn soft small', onclick: (e) => act(e.currentTarget, () => testModels('quick', e.currentTarget)) }, 'Quick test · ~30 s');
  const full = h('button', { class: 'btn primary small', onclick: (e) => act(e.currentTarget, () => testModels('full', e.currentTarget)) }, 'Full probe · ~5 min');
  // a test that runs (the one of the start-up too) can be stopped
  const stopTest = stopBtn(false, () => call('test.stop'), { style: 'display:none' });
  let testRuns = false;
  const testing = (on) => {
    testRuns = on;
    quick.disabled = full.disabled = on;
    stopTest.style.display = on ? '' : 'none';
  };
  call('test.status').then((st) => {
    if (!st.running) return;
    testing(true);
    progress.textContent = st.step || 'the test is running …';
    // what it measures is drawn as it comes (refresh); why it ended early is said here
    call('test.wait').then((r) => r?.error && toast(r.error, true)).catch((e) => toast(e.message, true)).finally(testEnded);
  }).catch(() => undefined);
  panes.models = h('section', { style: 'display:flex;flex-direction:column;gap:16px' },
    h('div', { class: 'card grid-form' }, fc('server', 'Server (OpenAI-compatible, ends in /v1)', baseUrl, 'baseUrl'), f('API key', apiKey, 'apiKey'), fc('helper', 'Helper server (summaries only, optional)', helperUrl, 'helperUrl'), f('Helper models', helperModels, 'helperModels')),
    h('div', { class: 'card', style: 'display:flex;flex-direction:column;gap:10px' }, h('div', { style: 'display:flex;align-items:center;gap:10px' }, h('b', { style: 'flex:1;display:flex;align-items:center;gap:6px' }, 'Models', info('Models', ACCESS_HELP.models)), h('button', { class: 'btn small', onclick: () => addName().focus() }, '+ Add model')), names, h('span', { class: 'muted', style: 'font-size:12px' }, 'The first one is the primary model; the others are backups. An empty list uses every model the server reports. A model added or removed here counts at once, and an added one gets its quick test.')),
    h('div', { style: 'display:flex;flex-wrap:wrap;align-items:center;gap:10px' }, h('h2', { style: 'margin:0;font-size:15px;flex:1;min-width:200px' }, 'Test'), progress, quick, full, stopTest),
    grid,
    h('p', { class: 'muted', style: 'margin:0;font-size:12px;line-height:1.7' }, 'Quick test: the model list, one short answer (first token, tokens per second), one native tool call and one small picture (does it see?) – nothing is saved. Full probe adds a small code edit in every edit format, a long prompt near the context window and parallel requests; the result is the capability profile the agent uses, kept for every project.'),
    tabFields.models,
  );
  function showModels(rows, at) {
    const cell = (st, text) => h('span', { class: `c-${st}` }, h('span', { 'aria-hidden': 'true' }, { ok: '✓ ', warn: '! ', fail: '✕ ', dash: '– ' }[st]), text);
    set(grid, 
      h('div', { class: 'tr th' }, ...['Model', 'Role', 'Answers', 'First token', 'Speed', 'Tool calls', 'Pictures', 'Code edit', 'Context'].map((x) => h('span', {}, x))),
      rows.length ? rows.map((m) => h('div', { class: 'tr', 'data-model': m.name },
        h('span', { class: 'mono', style: 'font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap', title: m.key }, m.name),
        h('span', { style: 'color:var(--text2)' }, roleWord(m.role)),
        m.testing ? cell('dash', 'testing …') : m.stopped ? cell('dash', 'not tested – stopped') : m.reachable === undefined ? cell('dash', 'not tested yet') : m.reachable ? cell('ok', 'yes') : cell('fail', 'no'),
        m.ttftMs !== undefined ? cell(m.ttftMs > 2000 ? 'warn' : 'ok', `${(m.ttftMs / 1000).toFixed(1)} s`) : cell('dash', '–'),
        m.tokensPerSec ? cell(m.tokensPerSec < 20 ? 'warn' : 'ok', `${Math.round(m.tokensPerSec)} tok/s`) : cell('dash', '–'),
        m.nativeTools === undefined ? cell('dash', '–') : m.nativeTools ? cell('ok', 'native') : cell('warn', 'text'),
        m.images === undefined ? cell('dash', '–') : m.images ? cell('ok', 'yes') : cell('warn', 'no'),
        m.editFormat ? cell(m.editFormat === 'whole' ? 'warn' : 'ok', m.editFormat === 'tool' ? 'edit_file' : m.editFormat === 'whole' ? 'whole file' : m.editFormat) : cell('dash', 'not measured'),
        m.contextWindow ? cell('ok', `${Math.round(m.contextWindow / 1024)}K`) : cell('dash', '–'),
        // why it could not be reached, under the row
        m.error && !m.testing ? h('span', { class: 'c-fail', 'data-error': m.name, title: m.detail ?? '', style: 'grid-column:1/-1;font-size:12px;line-height:1.5;white-space:normal;overflow-wrap:anywhere' }, m.error) : null,
        // … and why it is taken for one that does not see
        m.unseeing && !m.testing ? h('span', { class: 'why', 'data-unseeing': m.name }, `Pictures: ${m.unseeing.why}.${m.unseeing.tried ? ' If the model can see, its server runs without its vision part (llama.cpp: start it with the model\'s mmproj file, and without --no-mmproj).' : ''}`) : null,
      )) : h('div', { class: 'tr' }, h('span', { class: 'muted', style: 'grid-column:1/-1' }, 'Not measured yet – Quick test checks every model in about 30 seconds.')),
    );
    if (at && !testRuns) set(progress, 'measured ', since(at));
  }
  /** the table as the app knows the models now: one added is in it, a removed one is gone */
  let tableAsked = 0;
  async function drawTable() {
    const mine = ++tableAsked;
    const t = await call('models.rows').catch(() => undefined);
    // (an answer that a later one overtook is old)
    if (t && mine === tableAsked) showModels(t.rows, t.at);
  }
  /** the last test ended, or another one goes on after it */
  async function testEnded() {
    const st = await call('test.status').catch(() => ({ running: false }));
    // the side bar's marks and its "Testing the models …" at the same time as the table (not up to a second later)
    if (!st.running) void loadSide();
    testing(st.running);
    if (!st.running && !/^measured/.test(progress.textContent)) progress.textContent = '';
    // (it asked the servers: the state under their addresses is as new as the table)
    if (!st.running && tab === 'models') look();
    await drawTable();
  }
  // the names of a list that another one does not have
  const newIn = (list, before) => list.filter((m) => !before.includes(m));
  const modelList = () => ({
    models: [...names.querySelectorAll('input.mname')].map((i) => i.value.trim()).filter(Boolean),
    aliases: Object.fromEntries([...names.querySelectorAll('.r')].map((r) => [r.querySelector('input.mname').value.trim(), r.querySelector('input.malias').value.trim()]).filter(([n, al]) => n && al)),
  });
  // the list as it was last saved
  let listed = '';
  /** a model was added, removed or given a short name */
  function modelsChanged() {
    const { models, aliases } = modelList();
    const list = [...new Set(models)];
    if (list.length < models.length) toast(`${models.find((m, i) => models.indexOf(m) !== i)} is in the list already.`, true);
    if (JSON.stringify([list, aliases]) === listed) return;
    listed = JSON.stringify([list, aliases]);
    void save({ 'access.models': list, 'access.aliases': aliases });
  }
  /** the quick test of models just added; nothing waits for it */
  function testNew(added) {
    if (!added.length) return;
    testing(true);
    progress.textContent = `testing ${added.join(', ')} …`;
    call('test.added', { models: added }).then((r) => r.error && toast(r.error, true)).catch((e) => toast(e.message, true)).finally(testEnded);
  }
  async function testModels(kind, btn) {
    await flush();
    testing(true);
    progress.textContent = 'starting…';
    try {
      const r = await call('test.models', { kind });
      // what was measured before a stop or a failure is still shown
      await testEnded();
      if (r.rows?.some((x) => x.stopped)) showModels(r.rows, r.at);
      if (r.error) throw new Error(r.error);
    } finally {
      testing(false);
      btn.disabled = false;
    }
  }
  // --- agents: which there are, which one does what, and what every agent is told
  const agentRows = h('div', { class: 'agentlist', role: 'list', 'aria-label': 'Agents' });
  const agentsNow = async () => {
    const { agents } = await call('agents.list');
    agentsCache = undefined;
    // (one that is not there can be chosen all the same – it may be installed later; another one does the work until then)
    for (const o of tabFields.agents.querySelectorAll('[data-path="agents.session"] option, [data-path="agents.jira"] option, [data-path="agents.review"] option')) {
      const a = agents.find((x) => x.id === o.value);
      if (a) o.textContent = a.installed ? a.title : `${a.title} – missing`;
    }
    return agents;
  };
  /** the row of each agent: it stays, so that the answer of a check has its place also when the agents are looked at anew meanwhile */
  const rowOf = new Map();
  /** how often the place of an agent of this computer was changed: what a check said of the one before counts no more */
  let places = 0;
  function agentRow({ id, title, own }) {
    const state = h('span', { class: 'muted agentstate', style: 'font-size:12px' });
    const version = h('span', { class: 'mono muted', style: 'font-size:12px' });
    let checking = false;
    const row = {
      show: (a) => {
        version.textContent = a.version || (a.installed ? '' : '–');
        if (checking) return;
        state.textContent = a.installed ? '' : own ? a.missing ?? 'not on this computer' : 'not in this package';
        state.className = 'muted agentstate';
        // (one of this computer also where it is missing: the person has just put it there, or updated it)
        btn.disabled = !a.installed && !own;
      },
    };
    const btn = h('button', { class: 'btn small', 'aria-label': `Check ${title}`, onclick: () => act(btn, async () => {
      checking = true;
      state.textContent = 'starting…';
      state.className = 'muted agentstate';
      try {
        // (its place may have been typed a moment ago, or be changed while this one starts)
        let r;
        for (let of; of !== places;) {
          await flush();
          of = places;
          r = await call('agents.check', { id });
        }
        if (own) for (const a of await agentsNow()) if (a.id === id) row.show(a);
        state.textContent = r.ok ? `✓ works · ${r.version} · ${(r.ms / 1000).toFixed(1)} s` : `✕ ${r.error}`;
        state.className = `agentstate ${r.ok ? 'c-ok' : 'c-fail'}`;
      } catch (e) {
        state.textContent = '';
        throw e;
      } finally {
        checking = false;
      }
    }) }, 'Check');
    row.el = h('div', { class: 'agentrow', role: 'listitem', 'data-agent': id }, h('b', {}, title), version, state, btn);
    return row;
  }
  async function showAgents() {
    const agents = await agentsNow();
    for (const a of agents) {
      if (!rowOf.has(a.id)) agentRows.append(rowOf.set(a.id, agentRow(a)).get(a.id).el);
      rowOf.get(a.id).show(a);
    }
  }
  const core = agentCore({ saves, said: (x) => {
    begun(x);
    showBanner();
  } });
  panes.agents = h('section', { style: 'display:flex;flex-direction:column;gap:16px' },
    h('div', { class: 'card', style: 'display:flex;flex-direction:column;gap:10px' },
      h('div', { style: 'display:flex;align-items:baseline;gap:10px;flex-wrap:wrap' }, h('h2', { style: 'margin:0;font-size:14px;font-weight:600;color:var(--text)' }, 'Agents'), h('span', { class: 'muted', style: 'font-size:12px' }, 'In the package, offline – but Claude Code, which is the one installed on this computer. Check starts one.')),
      agentRows),
    tabFields.agents,
    core.el,
  );
  showAgents().catch((e) => toast(e.message, true));
  // --- jira
  const jUrl = inp({ placeholder: 'https://jira.company.local' });
  const jToken = inp({ type: 'password', placeholder: 'personal access token' });
  const jUser = inp({ placeholder: 'only for Jira Cloud (your e-mail) or a password login' });
  const jMention = inp({ placeholder: '@kurultay' });
  const jiraTest = testPanel('Test connection', () => retest('jira'));
  panes.jira = h('section', { style: 'display:flex;flex-direction:column;gap:16px' }, h('div', { class: 'card grid-form' }, fc('jira', 'Jira address', jUrl, 'jiraUrl'), f('Personal access token', jToken, 'jiraToken'), f('User name (optional)', jUser, 'jiraUser'), f('Request word in comments', jMention, 'jiraMention')), jiraTest.el, tabFields.jira);
  // --- git: GitLab or Azure DevOps – the one with a token is the server used, the other cannot be set up meanwhile
  const gUrl = inp({ placeholder: 'https://gitlab.company.local' });
  const gToken = inp({ type: 'password', placeholder: 'access token with scope api' });
  const gitTest = testPanel('Test GitLab', () => retest('gitlab'));
  const aUrl = inp({ placeholder: 'https://server/tfs/DefaultCollection' });
  const aToken = inp({ type: 'password', placeholder: 'personal access token (Code: read & write)' });
  const azureTest = testPanel('Test Azure DevOps', () => retest('azure'));
  const envTokens = { gitlab: false, azure: false };
  let gitSub = 'gitlab';
  const SUBS = { gitlab: 'GitLab', azure: 'Azure DevOps' };
  const subPanes = {
    gitlab: h('div', { style: 'display:flex;flex-direction:column;gap:16px' }, h('div', { class: 'card grid-form' }, fc('gitlab', 'GitLab address', gUrl, 'gitUrl'), f('Access token (scope api)', gToken, 'gitToken')), gitTest.el),
    azure: h('div', { style: 'display:flex;flex-direction:column;gap:16px' }, h('div', { class: 'card grid-form' }, fc('azure', 'Collection address', aUrl, 'azureUrl'), f('Personal access token', aToken, 'azureToken')), azureTest.el),
  };
  const subTabs = h('div', { class: 'seg gitsubs', role: 'tablist', 'aria-label': 'Git server' });
  const subNote = h('div', { class: 'note gitnote' });
  const subHost = h('div');
  /** which server has a token (typed here, or given by GITLAB_TOKEN / AZURE_TOKEN): that one is used and the other is closed */
  const holder = () => (gToken.value.trim() || envTokens.gitlab ? 'gitlab' : aToken.value.trim() || envTokens.azure ? 'azure' : undefined);
  function paintGit() {
    const owner = holder();
    if (owner) gitSub = owner;
    set(subTabs, ...Object.entries(SUBS).map(([k, label]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(gitSub === k), 'aria-pressed': String(gitSub === k), disabled: owner && owner !== k ? true : undefined, title: owner && owner !== k ? `${SUBS[owner]} is in use – remove its token to set up ${label}` : `Use ${label}`, onclick: () => { gitSub = k; paintGit(); look(); } }, label)));
    const other = owner && owner === 'gitlab' ? 'azure' : 'gitlab';
    set(subNote, owner
      ? `${SUBS[owner]} is the git server Kurultay uses${envTokens[owner] ? ` – its token comes from ${owner === 'gitlab' ? 'GITLAB_TOKEN' : 'AZURE_TOKEN'}` : ''}. ${SUBS[other]} cannot be set up while it has a token.`
      : 'Set up GitLab or Azure DevOps: the one you give a token is the git server Kurultay uses.');
    // (not anew at every letter of a token: its field would be left, and saved, with the first one)
    if (subHost.firstChild !== subPanes[gitSub]) set(subHost, subPanes[gitSub]);
  }
  for (const t of [gToken, aToken]) t.addEventListener('input', () => paintGit());
  panes.git = h('section', { style: 'display:flex;flex-direction:column;gap:16px' }, h('div', { style: 'display:flex;flex-direction:column;gap:8px' }, subTabs, subNote), subHost, tabFields.gitlab);
  // --- general
  let theme = 'dark';
  const search = h('input', { class: 'inp', type: 'search', placeholder: 'Find a setting – e.g. timeout, build, commands', 'aria-label': 'Find a setting', style: 'flex:1;min-width:220px' });
  search.addEventListener('input', () => {
    const q = search.value.trim().toLowerCase();
    for (const c of controls) c.row.hidden = !!q && !`${c.d.label} ${c.d.help} ${c.d.path} ${c.d.section}`.toLowerCase().includes(q);
    for (const card of paneHost.querySelectorAll('.setcard')) card.hidden = ![...card.querySelectorAll('.setrow')].some((r) => !r.hidden);
  });
  const themeBtns = h('div', { class: 'themes', role: 'radiogroup', 'aria-label': 'Theme' });
  const PREVIEW = {
    dark: { label: 'Dark', note: 'default', bg: '#0B0B0C', side: '#0F0F11', panel: '#141416', line: '#26262A', text: '#EDEDEF', muted: '#2E2E34', a: '#B2A5DC', b: '#8CCBA2', c: '#DCC28A' },
    light: { label: 'Light', note: 'for bright rooms', bg: '#FAFAFA', side: '#F4F4F5', panel: '#FFFFFF', line: '#E4E4E7', text: '#18181B', muted: '#D4D4D8', a: '#7563A8', b: '#3E8A5C', c: '#8F7230' },
  };
  function renderThemes() {
    set(themeBtns, ...Object.entries(PREVIEW).map(([idk, p]) => h('button', { class: 'theme', role: 'radio', 'aria-checked': String(theme === idk), onclick: () => {
      theme = idk;
      setTheme(theme);
      renderThemes();
      void saves(call('settings.save', { theme }).then(took));
    } },
      h('span', { class: 'pv', 'aria-hidden': 'true', style: `background:${p.bg};border-color:${p.line}` },
        h('span', { class: 'sb', style: `background:${p.side};border-color:${p.line}` }, h('span', { style: 'height:10px;background:#8AA6E0' }), h('span', { style: `background:${p.muted}` }), h('span', { style: `background:${p.muted}` }), h('span', { style: `background:${p.muted}` })),
        h('span', { class: 'mn' }, h('span', { style: `height:8px;width:60%;background:${p.text}` }), h('span', { style: `height:20px;border-radius:5px;background:${p.panel};border:1px solid ${p.line}` }), h('span', { style: 'display:flex;gap:6px;height:8px' }, h('span', { style: `width:28px;height:8px;background:${p.a}` }), h('span', { style: `width:40px;height:8px;background:${p.b}` }), h('span', { style: `width:22px;height:8px;background:${p.c}` })))),
      h('span', { class: 'radio' }, h('i'), h('b', {}, p.label), h('span', { class: 'muted', style: 'font-size:12px' }, p.note)))));
  }
  // --- editor: how the app looks – the theme and the size of the work area's text
  let textSize = 100;
  const sizeBtns = h('div', { class: 'tags sizes', role: 'radiogroup', 'aria-label': 'Text size' });
  function renderSizes() {
    set(sizeBtns, ...[80, 90, 100, 110, 125, 150].map((n) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(textSize === n), onclick: () => {
      textSize = n;
      setTextSize(n);
      renderSizes();
      void saves(call('settings.save', { textSize: n }).then(took));
    } }, n === 100 ? '100 % (default)' : `${n} %`)));
  }
  // the key that sends a message: Enter by default, Ctrl+Enter for whoever prefers it
  const sendBtns = h('div', { class: 'tags sizes', role: 'radiogroup', 'aria-label': 'Send with' });
  function renderSend() {
    const now = S.info?.sendKey === 'ctrl-enter' ? 'ctrl-enter' : 'enter';
    set(sendBtns, ...[['enter', 'Enter (default)'], ['ctrl-enter', 'Ctrl+Enter']].map(([k, label]) => h('button', { type: 'button', role: 'radio', 'data-send': k, 'aria-checked': String(now === k), onclick: () => void saves(call('settings.save', { ui: { sendKey: k } }).then((r) => {
      if (S.info) S.info.sendKey = k;
      renderSend();
      took(r);
    })) }, label)));
  }
  const sample = h('div', { class: 'worklog', 'aria-hidden': 'true' }, h('div', { class: 'log', style: 'max-height:none' },
    h('div', { class: 'step t-read' }, h('h3', {}, h('span', { class: 'tt' }, '0:04'), h('span', { class: 'tag' }, 'READ'), h('span', { class: 'what' }, 'reading src/main.c')), h('div', { class: 'ln' }, '42| int main(void) {'))));
  const card = (title, note, ...body) => h('section', { class: 'card', 'aria-label': title, style: 'display:flex;flex-direction:column;gap:12px' }, h('div', { style: 'display:flex;flex-wrap:wrap;align-items:baseline;gap:10px' }, h('h2', { style: 'margin:0;font-size:14px;font-weight:600;color:var(--text)' }, title), h('span', { class: 'muted', style: 'font-size:12px' }, note)), ...body);
  panes.editor = h('div', { style: 'display:flex;flex-direction:column;gap:14px' },
    card('Theme', 'saved in settings.json as "ui.theme"', themeBtns),
    card('Text size', 'the work log, the questions and the answers in the middle · "ui.textSize"', sizeBtns, sample),
    card('Send with', 'Enter: Shift+Enter makes a new line · Ctrl+Enter: Enter makes a new line · "ui.sendKey"', sendBtns),
  );
  const more = h('div', { class: 'muted', style: 'display:flex;flex-wrap:wrap;align-items:center;gap:10px;font-size:12px' });
  // --- general: the version and its updates
  const updState = h('span', { class: 'updstate', style: 'flex:1;min-width:240px;font-size:13px;line-height:1.5' });
  const checkNow = h('button', { class: 'btn small', onclick: (e) => act(e.currentTarget, async () => {
    const u = await call('update.check');
    S.update = u;
    showUpdate();
    if (u.state === 'error') toast(u.error, true);
  }) }, 'Check now');
  const restartNow = h('button', { class: 'btn primary small', style: 'display:none', onclick: (e) => act(e.currentTarget, () => api.restartForUpdate()) }, 'Restart now');
  function showUpdate() {
    const u = S.update;
    updState.textContent = updateText(u);
    updState.className = `updstate${u?.state === 'error' ? ' c-fail' : u?.state === 'ready' ? ' c-ok' : ''}`;
    checkNow.disabled = u?.state === 'checking' || u?.state === 'downloading';
    restartNow.style.display = u?.state === 'ready' ? '' : 'none';
  }
  const versionCard = card('Version', `Kurultay ${S.info?.version ?? ''} · updates from "Update file" below`, h('div', { style: 'display:flex;flex-wrap:wrap;align-items:center;gap:10px' }, updState, checkNow, restartNow));
  showUpdate();
  panes.general = h('div', { style: 'display:flex;flex-direction:column;gap:14px' },
    h('div', { style: 'display:flex;flex-wrap:wrap;align-items:center;gap:10px;max-width:720px' }, search),
    versionCard,
    tabFields.general,
    more,
  );

  // --- saving. One rule for every field: what was changed is saved when the field is left (a switch, a choice: at once).
  // Only that is sent – what the screen does not know cannot take the place of what is stored.
  const FIELDS = {
    baseUrl, apiKey, 'helper.baseUrl': helperUrl, 'helper.models': helperModels,
    'jira.url': jUrl, 'jira.token': jToken, 'jira.username': jUser, 'jira.mention': jMention,
    'gitlab.url': gUrl, 'gitlab.token': gToken, 'azure.url': aUrl, 'azure.token': aToken,
  };
  for (const [k, i] of Object.entries(FIELDS)) i.addEventListener('change', () => void save({ [`access.${k}`]: k === 'helper.models' ? i.value.split(',').map((x) => x.trim()).filter(Boolean) : i.value }));
  // what was not taken (another program holds the file, say) goes with the next one
  const waiting = new Map();
  let behind = false;
  let saving = Promise.resolve();
  /** `p`: a save on its way */
  function saves(p) {
    const done = p.then(() => { note.textContent = behind ? 'Not saved' : ''; }, (e) => {
      note.textContent = 'Not saved';
      toast(`Not saved: ${e.message}`, true);
    });
    saving = Promise.all([saving, done]);
    return done;
  }
  let shown = Promise.resolve();
  function save(changed) {
    for (const [k, v] of Object.entries(changed)) waiting.set(k, v);
    const sent = new Map(waiting);
    const p = {};
    for (const [k, v] of sent) {
      const [of, name] = [k.slice(0, k.indexOf('.')), k.slice(k.indexOf('.') + 1)];
      const part = (p[of] ??= {});
      if (of === 'values' || !name.includes('.')) part[name] = v;
      else (part[name.split('.')[0]] ??= {})[name.split('.')[1]] = v;
    }
    return saves(call('settings.save', p).then((r) => {
      behind = false;
      for (const [k, v] of sent) if (waiting.get(k) === v) waiting.delete(k);
      const before = view.access;
      view = r.view;
      shown = shown.then(pressEnded).then(() => showSaved(r, sent, before));
      return shown;
    }, (e) => {
      behind = true;
      throw e;
    }));
  }
  /** … of what has no field to be said under */
  const took = (r) => {
    view = r.view;
    begun(r.said);
    showBanner(r.problems);
  };
  /** the screen after a save: what the files hold now, the reasons of what could not be stored, the connections it changed */
  function showSaved(r, sent, before) {
    for (const c of controls) {
      const field = r.view.fields.find((x) => x.path === c.d.path);
      const mine = sent.has(`values.${c.d.path}`);
      if (mine) c.wrong(r.wrong[c.d.path]);
      // a field that is written in now, or whose value cannot be stored, keeps what is in it
      if (!field || r.wrong[c.d.path] || (!mine && c.changed())) continue;
      // (the files may have been edited meanwhile)
      if (!mine) c.put(field.value);
      c.saved(field.value);
      from(c, field);
    }
    begun(r.said);
    showBanner(r.problems);
    agentsCache = undefined;
    if (sent.has('values.agents.claudePath')) {
      places++;
      void showAgents().catch(() => undefined);
    }
    for (const [kind, keys] of Object.entries(MADE_WITH)) if (keys.some((k) => sent.has(`access.${k}`))) void conns[kind].check();
    // the models that came with it get their quick test: the ones added, or all of them once their server has its address
    const now = r.view.access;
    if (now.baseUrl) testNew(newIn(now.models, before.baseUrl ? before.models : []));
    void drawTable();
    void loadSide();
  }
  const from = (c, field) => {
    c.row.dataset.from = field.from;
    c.row.title = field.from === 'config.json' ? 'Set in config.json – changed here, it moves to settings.json' : '';
  };
  /** the field that is written in now is left */
  const leaveField = () => {
    const now = document.activeElement;
    if (now?.matches('input, textarea, select') && el.contains(now)) now.blur();
  };
  /** everything changed so far is saved */
  const flush = async () => {
    leaveField();
    if (waiting.size) void save({});
    await saving;
  };
  // the screen is left without its field being left first (a key opened another one), or the window closes
  const leave = () => {
    leaveField();
    if (waiting.size) void save({});
  };
  window.addEventListener('beforeunload', leave);
  window.addEventListener('screenleave', () => {
    window.removeEventListener('beforeunload', leave);
    leave();
  }, { once: true });
  // files that began anew, and where what they held is: said as long as the screen is open
  const anew = [];
  function begun(said = []) {
    anew.push(...said);
  }
  let lastProblems = [];
  function showBanner(problems = lastProblems) {
    lastProblems = problems;
    const items = [];
    if (view?.error) items.push(h('div', { class: 'banner fail' }, view.error));
    // the welcome belongs to the Models tab, and only until the model server is entered
    const welcome = tab === 'models' && view && !view.access.baseUrl;
    if (welcome) items.push(h('div', { class: 'banner info' }, 'Welcome. Enter the address of your model server and the model names. Each is saved when you leave its field, and the models get their quick test.'));
    if (view?.unfilled?.length) items.push(h('div', { class: 'banner warn' }, `Still to fill in: ${view.unfilled.join(', ')}`));
    // settings of Kurultay's own agent (an earlier version): said once, gone with the next save
    // (settings of an earlier version that nothing reads any more are not named: they go from settings.json at the next save)
    // (the missing address is what the welcome asks for)
    for (const p of anew) items.push(h('div', { class: 'banner warn' }, p));
    for (const p of problems) if (!welcome || !/address is missing$/.test(p)) items.push(h('div', { class: 'banner warn' }, p));
    set(banner, ...items);
    banner.style.cssText = items.length ? 'display:flex;flex-direction:column;gap:8px' : 'display:none';
  }
  function fill(v) {
    view = v;
    const a = v.access;
    baseUrl.value = a.baseUrl; apiKey.value = a.apiKey; helperUrl.value = a.helper.baseUrl; helperModels.value = a.helper.models.join(', ');
    set(names);
    (a.models.length ? a.models : ['']).forEach((m) => addName(m, a.aliases?.[m] ?? ''));
    listed = JSON.stringify(Object.values(modelList()));
    jUrl.value = a.jira.url; jToken.value = a.jira.token; jUser.value = a.jira.username; jMention.value = a.jira.mention;
    gUrl.value = a.gitlab.url; gToken.value = a.gitlab.token;
    aUrl.value = a.azure?.url ?? ''; aToken.value = a.azure?.token ?? '';
    Object.assign(envTokens, a.envTokens ?? {});
    if (!holder() && aUrl.value.trim() && !gUrl.value.trim()) gitSub = 'azure';
    paintGit();
    if (!controls.length) {
      // the settings for special cases stay in settings.json: the screen shows the ones a user changes
      for (const d of v.fields) if (!d.advanced) controls.push(settingControl(d));
      for (const c of controls) c.input.addEventListener('change', () => void save({ [`values.${c.d.path}`]: c.get() }));
      for (const t of Object.keys(tabFields)) set(tabFields[t], cards(t));
      void showAgents().catch(() => undefined);
      const hidden = v.fields.filter((d) => d.advanced).length;
      set(more, `${hidden} more settings for special cases are in settings.json, with their explanations.`, h('button', { class: 'btn small', onclick: (e) => act(e.currentTarget, () => api.openSettingsFile()) }, 'Open settings.json'));
    }
    for (const c of controls) {
      const field = v.fields.find((x) => x.path === c.d.path);
      if (!field) continue;
      c.put(field.value);
      c.saved(field.value);
      from(c, field);
    }
    theme = v.theme;
    renderThemes();
    textSize = v.textSize ?? 100;
    if (S.info && v.sendKey) S.info.sendKey = v.sendKey;
    renderSend();
    renderSizes();
    void drawTable();
    jiraTest.show(v.checks.jira);
    gitTest.show(v.checks.gitlab);
    azureTest.show(v.checks.azure);
    showBanner();
    paneHost.inert = false;
    look();
  }
  function showTab() {
    titleEl.textContent = `Settings · ${TAB_NAMES[tab]}`;
    set(paneHost, panes[tab]);
    showBanner();
  }
  /** a test's step (whoever started it), or its end */
  function testStep(id) {
    if (!id) return void testEnded();
    const model = id.split(': ')[0];
    if (!testRuns) testing(true);
    progress.textContent = id;
    // another model is asked now: the one before it shows what it measured
    if (model !== stepOf) void drawTable();
    stepOf = model;
  }
  let stepOf = '';
  showTab();
  const read = () => call('settings.get').then(fill);
  read().catch((e) => {
    banner.style.cssText = 'display:block';
    set(banner, h('div', { class: 'banner fail' }, `The settings could not be read: ${e.message} `, h('button', { class: 'btn small', onclick: (x) => act(x.currentTarget, read) }, 'Try again')));
  });
  // the tabs are the links in the panel
  const setTab = (t) => {
    leaveField();
    tab = TAB_NAMES[t] ? t : 'models';
    showTab();
    look();
  };
  return { el, setTab, refresh: (topic, id) => (topic === 'update' ? showUpdate() : topic === 'test' ? testStep(id) : undefined) };
}

// ---------- skills ----------

const TAG_USE = {
  analysis: ['Project – analysis', 'how to read the architecture, modules to know'],
  planning: ['Agent – before the first step', 'how to split the work, what to check first'],
  coding: ['Agent – while editing', 'code style, patterns, APIs to use or avoid'],
  build: ['Build & tests – the build', 'build commands, JDK, mirrors, profiles'],
  testing: ['Build & tests – the tests', 'test commands, which tests, test data'],
  formatting: ['Agent – after editing', 'formatter, line length, imports'],
  review: ['Review – a merge request review', 'what to look for in the change. In the front matter, languages: [cpp] and standard: ">=17" keep it to merge requests of that language and standard (c, cpp, java, python, …; without them: every review)'],
  deliver: ['Deliver – commit and merge request', 'how commits, branches and merge requests are named'],
  general: ['By keywords, as the task needs it', 'loaded when the task mentions its keywords, or always'],
};

/**
 * Skills: picked in the panel (grouped by tag); here one is written – its tag (the step it is
 * used at) and where it applies (every project, or one).
 */
function skillsScreen(arg) {
  let data;
  const editor = h('section', { class: 'skilled', 'aria-label': 'Skill' });
  const importBtn = h('button', { class: 'btn', onclick: (e) => act(e.currentTarget, async () => {
    const folder = await api.pickFolder();
    if (!folder) return;
    const r = await call('skills.import', { scope: 'global', project: '', folder });
    toast(`Imported for every project: ${r.imported.join(', ') || 'nothing new'}`);
    await refresh();
  }) }, 'Import a folder');
  const newBtn = h('a', { class: 'btn primary', href: '#/skills/new' }, icon('plus'), 'New skill');
  const titleEl = h('h1', {}, 'Skills');
  const el = h('main', { class: 'screen' }, h('div', { class: 'page' },
    h('header', { class: 'pagehead' }, h('div', { class: 'titles' }, titleEl), importBtn, newBtn),
    editor));

  async function refresh() {
    data = await call('skills.all').catch((e) => (toast(e.message, true), { targets: [], skills: [] }));
    S.skills = data;
    renderSide();
    render();
  }
  function render() {
    const isNew = arg === 'new';
    const k = isNew ? null : data.skills.find((x) => `${x.target}::${x.name}` === arg) ?? (arg ? null : data.skills[0]);
    if (!isNew && !k) {
      titleEl.textContent = 'Skills';
      set(editor, h('div', { class: 'empty', style: 'text-align:left' }, h('b', { style: 'color:var(--text)' }, data.skills.length ? 'Pick a skill in the panel.' : 'No skills yet.'), h('br'), 'Kurultay brings only the rules of its reviews (general, C, C++ and Java), which are not in this list: + New skill writes one of your own, Import a folder copies SKILL.md folders. A repository can carry its own (.agents/skills, .claude/skills …) – they show up here, read-only.'));
      return;
    }
    const ro = k ? !k.editable : false;
    let body = k?.body;
    if (isNew) body = null;
    const name = h('input', { class: 'inp mono', value: k?.name ?? 'new-skill', 'aria-label': 'Skill name', disabled: ro, style: 'flex:1;min-width:220px;font-size:14px' });
    let tag = k?.tag ?? 'general';
    const tagBtns = Object.keys(TAG_NAMES).map((t) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(t === tag), disabled: ro, onclick: () => { tag = t; tagBtns.forEach((b, i) => b.setAttribute('aria-checked', String(Object.keys(TAG_NAMES)[i] === t))); set(tagNote, tagText(t)); kwRow.hidden = t !== 'general'; } }, TAG_NAMES[t]));
    const tagText = (t) => [h('b', {}, `${TAG_NAMES[t]} – `), `used at ${TAG_USE[t][0]}: ${TAG_USE[t][1]}.`];
    const tagNote = h('div', { class: 'tagnote' }, tagText(tag));
    const where = h('select', { class: 'inp', 'aria-label': 'Applies to', disabled: ro || (k && !k.editable), style: 'min-width:320px' },
      data.targets.map((t) => h('option', { value: t.id, selected: t.id === (k?.target ?? 'global') }, t.kind === 'global' ? 'Every project (global)' : `${t.name}${t.kind === 'jira' ? ' (Jira repository)' : ' (this project only)'}`)));
    const enabled = h('input', { type: 'checkbox', checked: k ? k.enabled : true, disabled: ro });
    const always = h('input', { type: 'checkbox', checked: k ? k.always : false, disabled: ro });
    const kw = h('input', { class: 'inp', value: (k?.keywords ?? []).join(', '), placeholder: 'e.g. driver, uart', 'aria-label': 'Keywords', disabled: ro, style: 'flex:1;min-width:200px' });
    const text = h('textarea', { class: 'md', rows: '14', 'aria-label': 'SKILL.md', disabled: ro, spellcheck: 'false' });
    if (body !== null && body !== undefined) text.value = body;
    else call('skills.new', { name: name.value.trim() || 'new-skill' }).then((r) => (text.value = skillRenamed(r.body, 'new-skill', name.value.trim() || 'new-skill'))).catch(() => undefined);
    // the name as it is typed: the SKILL.md's name and its title (# name) follow it – a title the person wrote stays
    let shown = name.value.trim();
    name.addEventListener('input', () => {
      const to = name.value.trim();
      if (!to) return;
      if (text.value) text.value = skillRenamed(text.value, shown, to);
      shown = to;
    });
    // Preview: the SKILL.md as it reads (front matter as a table, the code coloured); Edit goes back
    const preview = h('div', { class: 'md skillpreview', hidden: true, 'aria-label': 'Preview' });
    const previewBtn = h('button', { type: 'button', class: 'btn small', 'aria-pressed': 'false', onclick: () => {
      const on = preview.hidden;
      if (on) set(preview, blocksEl(parseMarkdown(text.value)));
      preview.hidden = !on;
      text.hidden = on;
      previewBtn.textContent = on ? 'Edit' : 'Preview';
      previewBtn.setAttribute('aria-pressed', String(on));
    } }, 'Preview');
    // keywords only matter for a general skill: one with a step tag is given at its step anyway
    const kwRow = h('div', { class: 'srow', hidden: tag !== 'general' }, h('span', { class: 'muted', style: 'font-size:12px' }, 'Loaded when the task mentions'), kw);
    titleEl.textContent = isNew ? 'New skill' : k.name;
    set(editor,
      ro ? h('div', { class: 'banner warn' }, `This skill comes with the repository (${k.src.replace('from the repository · ', '')}) – change it there.`) : null,
      h('div', { class: 'srow' }, name, k?.path ? h('span', { class: 'mono muted', style: 'font-size:12px;overflow-wrap:anywhere' }, k.path) : null),
      h('div', { class: 'srow col' }, h('span', { class: 'muted', style: 'font-size:12px' }, 'Tag – the step where the skill is used'), h('div', { class: 'tags', role: 'radiogroup', 'aria-label': 'Tag' }, tagBtns), tagNote),
      h('div', { class: 'srow' }, h('label', { class: 'muted', style: 'font-size:12px' }, 'Applies to'), where, h('span', { class: 'muted', style: 'font-size:12px' }, 'every project, one project or a Jira repository')),
      h('div', { class: 'checks' }, h('label', {}, enabled, 'Enabled'), h('label', {}, always, 'Load it in every task (always)')),
      kwRow,
      h('div', { class: 'srow' }, h('label', { class: 'muted', style: 'font-size:12px' }, 'SKILL.md'), h('span', { class: 'grow' }), previewBtn), text, preview,
      ro ? null : h('div', { style: 'display:flex;flex-wrap:wrap;gap:10px;justify-content:flex-end' },
        isNew ? h('a', { class: 'btn small', href: '#/skills' }, 'Cancel') : h('button', { class: 'btn small danger', onclick: (e) => act(e.currentTarget, async () => {
          if (!(await ask(`Delete the skill "${k.name}"?`, h('p', {}, 'Its folder is removed.'), { ok: 'Delete', danger: true }))) return;
          await call('skills.delete', { scope: k.target === 'global' ? 'global' : 'project', project: k.target === 'global' ? '' : k.target, name: k.name });
          toast(`Deleted ${k.name}.`);
          location.hash = '#/skills';
          await refresh();
        }) }, 'Delete'),
        h('button', { class: 'btn small primary', onclick: (e) => act(e.currentTarget, async () => {
          const nm = name.value.trim();
          await call('skills.save', { target: where.value, previousTarget: k ? k.target : '', previous: k ? k.name : '', name: nm, body: text.value, tag, enabled: enabled.checked, always: always.checked, keywords: kw.value.split(',').map((x) => x.trim()).filter(Boolean) });
          toast('Saved.');
          const id = `${where.value}::${nm}`;
          if (arg !== id) location.hash = `#/skills/${encodeURIComponent(id)}`;
          else await refresh();
        }) }, 'Save'),
      ),
    );
  }
  void refresh();
  return { el, refresh: (topic) => (topic === 'skills' ? refresh() : undefined) };
}

// ---------- updates ----------

/** what the updater does, in a line (Settings › General and the bar) */
function updateText(u) {
  if (!u) return '';
  const when = u.checkedAt ? ` · looked ${relTime(u.checkedAt)}` : '';
  const failed = u.notApplied ? ` · The last update was not put in place: ${u.notApplied}` : '';
  return stateText() + failed;
  function stateText() {
  switch (u.state) {
    case 'checking': return 'Looking for a new version …';
    case 'current': return `Up to date – the server has ${u.latest}${when}`;
    case 'available': return `Kurultay ${u.latest} is on the server. Only the Windows exe replaces itself – download it from the update server${when}`;
    case 'downloading': return `Downloading Kurultay ${u.latest} … ${Math.round((u.progress ?? 0) * 100)} %`;
    case 'ready': return `Kurultay ${u.latest} is ready – "Restart now" opens it; otherwise it is put in place when Kurultay closes`;
    case 'applied': return `Kurultay ${u.latest} takes the place of this one when Kurultay closes – it opens the next time`;
    case 'error': return `Could not update: ${u.error}${when}`;
    default: return u.exe ? 'Not looked yet' : 'Not looked yet – only the Windows exe looks by itself';
  }
  }
}

/** "vX is ready – Restart now / Later": the new exe is in place; Later opens it the next time */
async function refreshUpdate() {
  S.update = await call('update.status').catch(() => S.update);
  const u = S.update;
  // the update before did not take the exe's place: said once, with where it stopped (its log next to the exe)
  if (u?.notApplied && !S.toldNotApplied) {
    S.toldNotApplied = true;
    toast(`The last update was not put in place: ${u.notApplied}`, true);
  }
  document.querySelector('.updatebar')?.remove();
  if (u?.state === 'ready' && S.updateLater !== u.latest) {
    const restart = h('button', { class: 'btn primary small', onclick: (e) => act(e.currentTarget, async () => {
      if (!(await api.restartForUpdate())) toast('The restart was cancelled – the new version opens the next time.');
    }) }, 'Restart now');
    const later = h('button', { class: 'btn small', onclick: () => {
      S.updateLater = u.latest;
      bar.remove();
      toast(`Kurultay ${u.latest} is put in place when you close Kurultay, and opens the next time.`);
    } }, 'Later');
    const bar = h('div', { class: 'updatebar', role: 'status' },
      h('div', { class: 'txt' }, h('b', {}, `Kurultay ${u.latest} is ready`), u.notes ? h('span', { class: 'muted' }, u.notes.split('\n')[0].replace(/^[-*]\s*/, '').replace(/\*\*|`/g, '')) : null),
      restart, later);
    document.body.append(bar);
  }
  S.screen?.refresh?.('update');
}

// ---------- routing ----------

function show() {
  const r = route();
  if (r.name === 'settings' && S.screen?.setTab) {
    S.screen.setTab(r.arg);
    renderSide();
    return;
  }
  window.dispatchEvent(new window.Event('screenleave'));
  const screen =
    r.name === 's' ? sessionScreen(r.arg) :
    r.name === 'new' ? sessionScreen(undefined, r.arg) :
    r.name === 'projects' ? sessionScreen(undefined, r.arg || S.projects?.[0]?.path, { fixed: true }) :
    r.name === 'ask' ? askScreen(r.arg) :
    r.name === 'jira' ? (r.arg ? issueScreen(r.arg) : jiraScreen()) :
    r.name === 'settings' ? settingsScreen(r.arg) :
    r.name === 'skills' ? skillsScreen(r.arg) :
    r.name === 'queue' ? queueScreen() :
    r.name === 'review' ? reviewScreen(r.arg) :
    sessionScreen(undefined);
  S.screen = screen;
  // the sidebar stays on the page, with what is pressed in it right now – the focus of what was chosen in it goes
  if (side.contains(document.activeElement)) document.activeElement.blur();
  setInPlace(app, side, screen.el);
  leftBoxes();
  renderSide();
  // the panel of questions, skills and reviews reads its list when it opens
  if (['ask', 'skills', 'review'].includes(place(r))) void loadSide();
  screen.focus?.();
}

// read again at most once a second (the side panel, the usage bars): a working agent changes them several times a second
const refreshSide = throttle(() => void loadSide(), 1000);
// the usage bars change often: only the status is read again
const refreshStatus = throttle(async () => {
  S.status = await call('status.get').catch(() => S.status);
  renderSide();
  S.screen?.status?.();
}, 1000);
/** Pictures that did not come through a box here (attached to a Jira issue) are made ready for a model, one by one. */
const lookAtPictures = oneAtATime(async () => {
  for (;;) {
    const p = await call('pictures.next').catch(() => ({}));
    if (!p.id) return;
    const seen = await seePicture(new window.File([p.data], p.name)).catch(() => undefined);
    await call('pictures.seen', { id: p.id, ...seen }).catch(() => undefined);
  }
});
selectMenus();
api.onChange((c) => {
  // (live: a running turn went on, or a review waits for something else – the side panel shows nothing of that)
  if (!c.live && ['projects', 'status', 'jira', 'session', 'settings', 'queue', 'ask', 'skills', 'reviews', 'local-review'].includes(c.topic)) refreshSide();
  else if (c.topic === 'usage') refreshStatus();
  if (c.topic === 'picture') return void lookAtPictures();
  // (it may be another Jira now, with the same numbers for other files)
  if (c.topic === 'settings') PREVIEWS.clear();
  if (c.topic === 'update') return void refreshUpdate();
  S.screen?.refresh?.(c.topic, c.id, c.live);
});
window.addEventListener('hashchange', show);
// links to other sites open in the browser
document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a[href^="http"]');
  if (a) {
    e.preventDefault();
    void api.openExternal(a.href);
  }
});

(async () => {
  try {
    S.info = await call('app.info');
    setTheme(S.info.theme);
    setTextSize(S.info.textSize);
    setDiffText(S.info.diffText ?? DIFF_TEXT.base, false);
  } catch (e) {
    toast(e.message, true);
  }
  await new Promise((drawn) => void loadSide(false, drawn).finally(drawn));
  void refreshUpdate();
  void lookAtPictures();
  if (!location.hash) history.replaceState(null, '', S.info && !S.info.configured ? '#/settings/models' : '#/new');
  show();
})();
