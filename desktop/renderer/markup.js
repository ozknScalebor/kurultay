// Text the app shows from models and from Jira, made readable: Markdown (answers, plans, skills) and
// Jira's wiki markup (issue descriptions) as blocks, and code coloured by its language. Pure
// functions with no DOM: app.js turns the blocks and tokens into elements (as text, never as HTML).

import { isMath, mathText } from './formula.js';

// ---------- code colouring ----------

const words = (s) => new Set(s.split(/\s+/).filter(Boolean));

const C_LIKE_TYPES = 'void bool char short int long float double signed unsigned size_t ssize_t int8_t int16_t int32_t int64_t uint8_t uint16_t uint32_t uint64_t wchar_t auto';
const LANGS = {
  c: { kw: words('if else for while do switch case default break continue return goto sizeof typedef struct union enum static extern const volatile register inline restrict NULL true false'), types: words(C_LIKE_TYPES), line: '//', block: ['/*', '*/'], pre: /^#\s*\w+/ },
  cpp: {
    kw: words('if else for while do switch case default break continue return goto sizeof typedef struct union enum static extern const volatile register inline class public private protected virtual override final template typename namespace using new delete this throw try catch noexcept constexpr consteval constinit decltype explicit friend mutable operator static_cast dynamic_cast reinterpret_cast const_cast nullptr true false co_await co_return co_yield concept requires'),
    types: words(`${C_LIKE_TYPES} std string vector map set unordered_map unique_ptr shared_ptr optional`), line: '//', block: ['/*', '*/'], pre: /^#\s*\w+/,
  },
  java: {
    kw: words('abstract assert break case catch class const continue default do else enum extends final finally for goto if implements import instanceof interface native new package private protected public return static strictfp super switch synchronized this throw throws transient try volatile while var record yield sealed permits non-sealed true false null'),
    types: words('boolean byte char short int long float double void String Object Integer Long Boolean List Map Set Optional'), line: '//', block: ['/*', '*/'], annot: true,
  },
  js: {
    kw: words('break case catch class const continue debugger default delete do else export extends finally for function if import in instanceof let new return super switch this throw try typeof var void while with yield async await of static get set from as true false null undefined NaN Infinity'),
    types: words('string number boolean any unknown never object interface type enum implements namespace declare readonly abstract private public protected keyof infer'), line: '//', block: ['/*', '*/'], template: true, annot: true,
  },
  go: {
    kw: words('break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var true false nil iota'),
    types: words('bool byte complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr any'), line: '//', block: ['/*', '*/'], raw: '`',
  },
  rust: {
    kw: words('as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while'),
    types: words('i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str String Vec Option Result Box'), line: '//', block: ['/*', '*/'], annot: true,
  },
  csharp: {
    kw: words('abstract as base break case catch class const continue default delegate do else enum event explicit extern finally fixed for foreach goto if implicit in interface internal is lock namespace new operator out override params private protected public readonly ref return sealed sizeof stackalloc static struct switch this throw try typeof unchecked unsafe using virtual volatile while var async await true false null'),
    types: words('bool byte char decimal double float int long object sbyte short string uint ulong ushort void'), line: '//', block: ['/*', '*/'], pre: /^#\s*\w+/,
  },
  python: {
    kw: words('and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case True False None self'),
    types: words('int float str bool list dict set tuple bytes object type'), line: '#', triple: true, decor: true,
  },
  shell: { kw: words('if then else elif fi for while until do done case esac in function return exit export local readonly set unset shift source echo cd'), types: new Set(), line: '#', vars: true },
  sql: { kw: words('select from where and or not insert into values update set delete create table alter drop index join left right inner outer on group by order having limit offset as distinct union all null is in like between case when then else end primary key foreign references default'), types: words('int integer bigint varchar char text date timestamp boolean decimal numeric'), line: '--', block: ['/*', '*/'], nocase: true },
  cmake: { kw: words('if else elseif endif foreach endforeach while endwhile function endfunction macro endmacro return set unset option include project'), types: new Set(), line: '#', vars: true, calls: true },
  json: { kw: words('true false null'), types: new Set(), keys: true },
  yaml: { kw: words('true false null yes no on off'), types: new Set(), line: '#', yaml: true },
};
const ALIAS = {
  'c++': 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', hxx: 'cpp', h: 'cpp', ino: 'cpp',
  javascript: 'js', jsx: 'js', mjs: 'js', cjs: 'js', ts: 'js', tsx: 'js', typescript: 'js', node: 'js',
  golang: 'go', rs: 'rust', cs: 'csharp', 'c#': 'csharp', py: 'python', python3: 'python', py3: 'python',
  sh: 'shell', bash: 'shell', zsh: 'shell', console: 'shell', shellsession: 'shell', bat: 'shell', cmd: 'shell', powershell: 'shell', ps1: 'shell',
  yml: 'yaml', html: 'xml', xhtml: 'xml', svg: 'xml', pom: 'xml', xsd: 'xml', plsql: 'sql', mysql: 'sql', postgresql: 'sql',
  kotlin: 'java', kt: 'java', scala: 'java', groovy: 'java', gradle: 'java', patch: 'diff', 'cmakelists.txt': 'cmake',
};
const NAMES = { c: 'C', cpp: 'C++', java: 'Java', js: 'JavaScript', go: 'Go', rust: 'Rust', csharp: 'C#', python: 'Python', shell: 'Shell', sql: 'SQL', cmake: 'CMake', json: 'JSON', yaml: 'YAML', xml: 'XML', diff: 'Diff' };

/** The language a code fence or a Jira {code:…} names, as one this file knows; '' when it knows none. */
export function normLang(name) {
  const n = String(name ?? '').trim().toLowerCase().split(/[\s{,]/)[0];
  const l = ALIAS[n] ?? n;
  return LANGS[l] || l === 'xml' || l === 'diff' ? l : '';
}

/** What a language is called on a code block's header. */
export function langLabel(lang) {
  return NAMES[lang] ?? '';
}

/** The language of a file, from its name (CMakeLists.txt, pom.xml, x.hpp …). */
export function langOfPath(path) {
  const base = String(path ?? '').split(/[\\/]/).pop().toLowerCase();
  if (base === 'cmakelists.txt' || base.endsWith('.cmake')) return 'cmake';
  if (base === 'dockerfile' || base === 'makefile') return 'shell';
  const ext = base.includes('.') ? base.split('.').pop() : '';
  return normLang(ext === 'h' ? 'cpp' : ext);
}

/** The language of code that does not say it: the strongest hints first. */
export function guessLang(code) {
  const s = String(code ?? '');
  const t = s.trimStart();
  if (/^(diff --git|--- a\/|\+\+\+ b\/|@@ -\d)/m.test(s) && /^[+-]/m.test(s)) return 'diff';
  if (/^<(\?xml|!DOCTYPE|[A-Za-z][\w:-]*[\s>])/.test(t)) return 'xml';
  if (/^[[{]/.test(t)) {
    try {
      JSON.parse(s);
      return 'json';
    } catch {
      /* not JSON */
    }
  }
  if (/^#include\s*[<"]|\bstd::|\btemplate\s*<|::\w+\s*\(/.test(s)) return 'cpp';
  if (/^package\s+[\w.]+;|\bpublic\s+(final\s+)?(class|interface|enum|record)\b|\bSystem\.out\./m.test(s)) return 'java';
  if (/^package\s+\w+$|\bfunc\s+(\(\w+ \*?\w+\)\s*)?\w+\(|:=/m.test(s)) return 'go';
  if (/^\s*(def|class)\s+\w+.*:\s*$|^\s*(from\s+\S+\s+)?import\s+\w+(\s+as\s+\w+)?\s*$|\bself\./m.test(s)) return 'python';
  if (/\b(const|let)\s+\w+\s*=|=>|\bfunction\s*\w*\(|\bconsole\.log\(|\brequire\(/.test(s)) return 'js';
  if (/^\s*(cmake_minimum_required|add_executable|add_library|target_link_libraries)\s*\(/im.test(s)) return 'cmake';
  if (/^\s*(SELECT|INSERT|UPDATE|DELETE|CREATE\s+TABLE)\b/im.test(s)) return 'sql';
  if (/^(\$ |#!\/)|^\s*(sudo|apt|npm|mvn|\.\/mvnw|git|cmake|make|cd|export|ls|cat|grep|docker|pip|node|gradle)\b/m.test(s)) return 'shell';
  if (/^[\w-]+:\s*(\S.*)?$/m.test(s) && /^\s+[\w-]+:|^\s*- /m.test(s)) return 'yaml';
  if (/^\s*#\s*(include|define|ifn?def)\b|\b(int|void|char)\s+\w+\s*\(/m.test(s)) return 'c';
  return '';
}

/** Merge a token into the list (neighbours of the same kind become one). */
function push(out, c, v) {
  if (!v) return;
  const last = out[out.length - 1];
  if (last && last.c === c) last.v += v;
  else out.push({ c, v });
}

function xmlTokens(s, out) {
  const re = /(<!--[\s\S]*?(?:-->|$))|(<!\[CDATA\[[\s\S]*?(?:\]\]>|$))|(<\/?)([\w:.-]+)|(\/?>)|([\w:.-]+)(?==)|("[^"]*"|'[^']*')|(&\w+;)/g;
  let last = 0;
  let inTag = false;
  for (const m of s.matchAll(re)) {
    push(out, null, s.slice(last, m.index));
    if (m[1]) push(out, 'c', m[1]);
    else if (m[2]) push(out, 's', m[2]);
    else if (m[3]) {
      push(out, null, m[3]);
      push(out, 'k', m[4]);
      inTag = true;
    } else if (m[5]) {
      push(out, null, m[5]);
      inTag = false;
    } else if (m[6] && inTag) push(out, 't', m[6]);
    else if (m[7] && inTag) push(out, 's', m[7]);
    else if (m[8]) push(out, 'n', m[8]);
    else push(out, null, m[0]);
    last = m.index + m[0].length;
  }
  push(out, null, s.slice(last));
  return out;
}

/**
 * The code as tokens {c, v}: c is the kind (k keyword, t type, f function, s string, n number,
 * c comment, p preprocessor / annotation) or null for plain text. Joining every v gives the code back.
 */
export function highlight(code, lang) {
  const s = String(code ?? '');
  const out = [];
  if (lang === 'xml') return xmlTokens(s, out);
  if (lang === 'diff') {
    for (const line of s.split(/(?<=\n)/)) push(out, /^(\+\+\+|---)/.test(line) ? 'p' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : line.startsWith('@@') ? 'hunk' : null, line);
    return out;
  }
  const L = LANGS[lang];
  if (!L) {
    push(out, null, s);
    return out;
  }
  let i = 0;
  let lineStart = true;
  const n = s.length;
  while (i < n) {
    const ch = s[i];
    const rest = (k) => s.startsWith(k, i);
    // comments
    if (L.block && rest(L.block[0])) {
      const e = s.indexOf(L.block[1], i + L.block[0].length);
      const end = e < 0 ? n : e + L.block[1].length;
      push(out, 'c', s.slice(i, end));
      i = end;
      continue;
    }
    if (L.line && rest(L.line) && !(lang === 'shell' && i > 0 && /[\w$]/.test(s[i - 1]))) {
      const e = s.indexOf('\n', i);
      const end = e < 0 ? n : e;
      push(out, 'c', s.slice(i, end));
      i = end;
      continue;
    }
    // preprocessor lines (#include …) and annotations / decorators (@Override, @app.route)
    if (L.pre && lineStart && ch === '#') {
      const m = L.pre.exec(s.slice(i));
      if (m) {
        push(out, 'p', m[0]);
        i += m[0].length;
        // the header of an #include is a string
        const inc = /^\s*(<[^>\n]*>|"[^"\n]*")/.exec(s.slice(i));
        if (/include|import/.test(m[0]) && inc) {
          push(out, null, inc[0].slice(0, inc[0].length - inc[1].length));
          push(out, 's', inc[1]);
          i += inc[0].length;
        }
        lineStart = false;
        continue;
      }
    }
    if ((L.annot || L.decor) && ch === '@' && /[A-Za-z_]/.test(s[i + 1] ?? '')) {
      const m = /^@[\w.]+/.exec(s.slice(i));
      push(out, 'p', m[0]);
      i += m[0].length;
      continue;
    }
    // strings
    if (L.triple && (rest('"""') || rest("'''"))) {
      const q = s.slice(i, i + 3);
      const e = s.indexOf(q, i + 3);
      const end = e < 0 ? n : e + 3;
      push(out, 's', s.slice(i, end));
      i = end;
      continue;
    }
    if (ch === '"' || ch === "'" || (L.template && ch === '`') || (L.raw && ch === L.raw)) {
      // a lone ' in shell text or a Rust lifetime is not a string when nothing closes it on the line
      let j = i + 1;
      const multi = ch === '`';
      while (j < n && s[j] !== ch && (multi || s[j] !== '\n')) j += s[j] === '\\' && ch !== '`' ? 2 : 1;
      if (j >= n || s[j] !== ch) {
        push(out, null, ch);
        i++;
        continue;
      }
      push(out, 's', s.slice(i, j + 1));
      i = j + 1;
      lineStart = false;
      continue;
    }
    // shell / CMake variables
    if (L.vars && ch === '$') {
      const m = /^\$(\{[^}\n]*\}|\w+|[@*#?$!0-9-])/.exec(s.slice(i));
      if (m) {
        push(out, 't', m[0]);
        i += m[0].length;
        continue;
      }
    }
    // numbers
    if (/[0-9]/.test(ch) && !/[\w.]/.test(s[i - 1] ?? '')) {
      const m = /^(0[xX][\da-fA-F_']+|0[bB][01_']+|\d[\d_']*(\.\d[\d_']*)?([eE][+-]?\d+)?)[uUlLfFdD]*/.exec(s.slice(i));
      push(out, 'n', m[0]);
      i += m[0].length;
      lineStart = false;
      continue;
    }
    // words
    if (/[A-Za-z_]/.test(ch)) {
      const m = /^[A-Za-z_][\w]*/.exec(s.slice(i));
      const w = m[0];
      const key = L.nocase ? w.toLowerCase() : w;
      const after = s.slice(i + w.length);
      let c = null;
      if (L.keys && /^"/.test(after)) c = null;
      if (L.kw.has(key)) c = 'k';
      else if (L.types.has(key)) c = 't';
      else if ((L.calls || !L.yaml) && /^\s*\(/.test(after)) c = 'f';
      else if (L.yaml && lineStart && /^\s*:/.test(after)) c = 't';
      else if (!L.nocase && /^[A-Z][a-z0-9]+[A-Za-z0-9]*$/.test(w) && lang !== 'shell' && lang !== 'yaml') c = 't';
      push(out, c, w);
      i += w.length;
      lineStart = false;
      continue;
    }
    if (ch === '\n') lineStart = true;
    else if (!/\s/.test(ch)) lineStart = false;
    push(out, null, ch);
    i++;
  }
  // JSON: the keys of objects as names (a string followed by ':')
  if (lang === 'json') for (let k = 0; k < out.length - 1; k++) if (out[k].c === 's' && /^\s*:/.test(out[k + 1].v)) out[k].c = 't';
  return out;
}

// ---------- Markdown ----------

/**
 * A formula in LaTeX: $$…$$, \[…\], \(…\), $…$ – as a word of the text, with a blank or a mark of the sentence beside it
 * or a suffix ($n$'in). In the middle of something – a path, a pattern, ${A}-${B} – it is none (nor is money: isMath).
 */
const FORMULA = new RegExp(`(?<![^\\s(\\[“«–—-])(?:${/\$\$((?:[^$\\]|\\[\s\S])+?)\$\$|\\\[([\s\S]{1,2000}?)\\\]|\\\(([\s\S]{1,2000}?)\\\)|\$(?![\s${])((?:[^$\\\n]|\\[^\n])+?)(?<!\s)\$/.source})(?=$|[\\s.,;:!?…)\\]”»–—-]|['’]\\S)`);
/** the formulas within bold or italic words, or a link's: as text, one that is not known as it was written */
const readable = (v) => v.replace(new RegExp(FORMULA, 'g'), (all, ...of) => {
  const tex = of.slice(0, 4).find((x) => x !== undefined);
  return (isMath(tex, all.slice(0, 2)) ? mathText(tex) : undefined) ?? all;
});

/**
 * Inline Markdown as parts: {k:'text'|'code'|'b'|'i'|'a', v, href?}. Code spans first (nothing inside
 * them is formatted), then formulas as text (code, as written, when one is not known), links, bold, italic, bare URLs.
 * `own`: a person's own words – they stand there as written, a formula too.
 */
export function inline(text, own = false) {
  const out = [];
  const s = String(text ?? '');
  const re = new RegExp(`${/(`+)([\s\S]*?[^`])\1(?!`)|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*\n]+?)\*\*|__([^_\n]+?)__|(?<![\w*])\*([^*\s][^*\n]*?)\*(?![\w*])|(?<![\w_])_([^_\s][^_\n]*?)_(?![\w_])|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/.source}${own ? '' : `|${FORMULA.source}`}`, 'g');
  const inner = own ? (v) => v : readable;
  let last = 0;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const tex = m[10] ?? m[11] ?? m[12] ?? m[13];
    if (tex !== undefined && !isMath(tex, m[0].slice(0, 2))) {
      // (no formula: what stands between the two marks is read as ever)
      re.lastIndex = m.index + 1;
      continue;
    }
    if (m.index > last) out.push({ k: 'text', v: s.slice(last, m.index) });
    if (tex !== undefined) {
      const v = mathText(tex);
      out.push(v === undefined ? { k: 'code', v: m[0] } : { k: 'text', v });
    } else if (m[1]) out.push({ k: 'code', v: m[2].replace(/^ (.*) $/, '$1') });
    else if (m[3]) out.push({ k: 'a', v: inner(m[3]), href: m[4] });
    else if (m[5] ?? m[6]) out.push({ k: 'b', v: inner(m[5] ?? m[6]) });
    else if (m[7] ?? m[8]) out.push({ k: 'i', v: inner(m[7] ?? m[8]) });
    else if (m[9]) out.push({ k: 'a', v: m[9], href: m[9] });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ k: 'text', v: s.slice(last) });
  return out;
}

/** The cells of a table row: a | in `code` or written \| is part of its cell. */
const tableRow = (l) => {
  const cells = [];
  let cur = '';
  let code = false;
  const s = l.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (c === '`') {
      code = !code;
      cur += c;
    } else if (c === '|' && !code) {
      cells.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  cells.push(cur.trim());
  return cells;
};

/**
 * Markdown as blocks: {k:'h', level, text} · {k:'p', text} (its line breaks kept) · {k:'code', lang, code}
 * · {k:'ul'|'ol', items:[{text, depth}]} · {k:'quote', text} · {k:'table', head, rows} · {k:'hr'}.
 * A YAML front matter (a SKILL.md) is a block {k:'meta', rows:[[key, value]]}.
 */
export function parseMarkdown(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let i = 0;
  if (lines[0] === '---') {
    const end = lines.indexOf('---', 1);
    if (end > 0) {
      blocks.push({ k: 'meta', rows: lines.slice(1, end).filter((l) => /^[\w-]+\s*:/.test(l)).map((l) => [l.split(':')[0].trim(), l.slice(l.indexOf(':') + 1).trim()]) });
      i = end + 1;
    }
  }
  let para = [];
  const flush = () => {
    if (para.length) blocks.push({ k: 'p', text: para.join('\n') });
    para = [];
  };
  while (i < lines.length) {
    const l = lines[i];
    const fence = /^(\s*)(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/.exec(l);
    if (fence) {
      flush();
      const close = new RegExp(`^\\s*${fence[2][0] === '`' ? '`' : '~'}{${fence[2].length},}\\s*$`);
      const body = [];
      i++;
      while (i < lines.length && !close.test(lines[i])) body.push(lines[i++].replace(new RegExp(`^ {0,${fence[1].length}}`), ''));
      i++;
      const code = body.join('\n');
      blocks.push({ k: 'code', lang: normLang(fence[3]) || guessLang(code), code });
      continue;
    }
    // a formula over several lines: its lines are its own (one that starts with + or - is no list)
    const tex = /^\s*(\$\$|\\\[)(?!.*(?:\$\$|\\\]))/.exec(l);
    if (tex) {
      const close = tex[1] === '$$' ? '$$' : '\\]';
      // (no longer than this: the lines are not read to the end for each one that only begins so)
      const more = lines.slice(i + 1, i + 40);
      const end = more.findIndex((x) => x.includes(close));
      if (end >= 0 && isMath([l.replace(tex[0], ''), ...more.slice(0, end), more[end].split(close)[0]].join('\n'), tex[1])) {
        para.push(l, ...more.slice(0, end + 1));
        i += end + 2;
        continue;
      }
    }
    const hd = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(l);
    if (hd) {
      flush();
      blocks.push({ k: 'h', level: hd[1].length, text: hd[2] });
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) {
      flush();
      blocks.push({ k: 'hr' });
      i++;
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1] ?? '')) {
      flush();
      const head = tableRow(l);
      const rows = [];
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(tableRow(lines[i++]));
      blocks.push({ k: 'table', head, rows });
      continue;
    }
    const li = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(l);
    if (li) {
      flush();
      const ordered = /\d/.test(li[2]);
      const items = [];
      while (i < lines.length) {
        const m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
        if (m && /\d/.test(m[2]) === ordered) items.push({ text: m[3], depth: Math.min(3, Math.floor(m[1].replace(/\t/g, '    ').length / 2)), ...(ordered ? { n: parseInt(m[2], 10) } : {}) });
        else if (!m && items.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*(`{3,}|~{3,})/.test(lines[i])) items[items.length - 1].text += `\n${lines[i].trim()}`;
        else break;
        i++;
      }
      blocks.push({ k: ordered ? 'ol' : 'ul', items });
      continue;
    }
    if (/^\s*>/.test(l)) {
      flush();
      const q = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) q.push(lines[i++].replace(/^\s*> ?/, ''));
      blocks.push({ k: 'quote', text: q.join('\n') });
      continue;
    }
    if (!l.trim()) {
      flush();
      i++;
      continue;
    }
    para.push(l);
    i++;
  }
  flush();
  return blocks;
}

/** what no word of a text is about: code, a $skill – and an address, a file or a path ("PLAN.md dosyasında kaç başlık var?") */
const NOT_WORDS = /```[\s\S]*?```|`[^`\n]*`|(?<![\p{L}\d])[$@][\w-]+/gu;
const PLACE = /[\\/]|\w\.\w/;
/**
 * The words without Turkish and English differing in their i ("ADIM ADIM", "Planı"). (Each word is looked at once: a
 * pattern that is tried from every character of one takes a minute for a pasted dump of 60,000.)
 */
const plainWords = (text) => String(text ?? '').replace(NOT_WORDS, ' ').replace(/\S+/g, (w) => (PLACE.test(w) ? ' ' : w)).replace(/[İIı]/g, 'i').toLowerCase().replace(/[*_]/g, '');
// "plan" with what Turkish puts at its end (planı, planla, planlar mısın) – not planned, planlanan, plansız, planet, plant
const PLAN = /(?<!\p{L})(?:planning|plan(?![sntekcö]|lan|ör)\p{L}*)|(?<!\p{L})(?:adim adim|step[ -]by[ -]step|steps to)(?!\p{L})/u;
/** a line that names the list under it: "Steps", "Önerilen adımlar:" */
const STEPS_HEAD = /^(?:(?:the|next|proposed|suggested|implementation|sonraki|önerilen|uygulama) )*(?:steps|adimlari?)\s*:?$/u;

/** Does a message ask for a plan, or how something is done step by step (Turkish and English)? */
export const asksPlan = (text) => PLAN.test(plainWords(text));

/**
 * The steps of a plan in an answer: a numbered list – top-level items numbered 1, 2, 3 … (a blank line or
 * the details under a step do not break it; a list that starts again at 1 is another one). A list is not a
 * plan by itself (the headings of a file, numbered): the message asked for one (`asked`), or the words over
 * the list – its heading, the lines right above it – speak of one. Of several, one that is spoken of so,
 * then the longest. Each step names its block and item, so the window can mark that list item. Fewer than
 * two steps: no plan.
 */
export function planSteps(text, asked = true) {
  const blocks = parseMarkdown(text);
  const runs = [];
  let cur;
  /** the heading the blocks read now stand under */
  let head = '';
  blocks.forEach((b, bi) => {
    if (b.k === 'h') head = b.text;
    if (b.k !== 'ol') return;
    const over = [head, blocks[bi - 1]?.k === 'p' ? blocks[bi - 1].text : ''].map(plainWords);
    b.items.forEach((it, ii) => {
      if (it.depth) return;
      if (it.n === 1) runs.push((cur = { steps: [], told: over.some((x) => PLAN.test(x) || STEPS_HEAD.test(x.trim())) }));
      else if (cur && it.n !== cur.steps.length + 1) cur = undefined;
      cur?.steps.push({ n: it.n, text: it.text.split('\n')[0].trim(), block: bi, item: ii });
    });
  });
  const plans = runs.filter((r) => r.steps.length >= 2 && (asked || r.told));
  return plans.sort((a, b) => Number(b.told) - Number(a.told) || b.steps.length - a.steps.length)[0]?.steps ?? [];
}

// ---------- diffs ----------

/**
 * A unified diff (git diff) file by file, each line with its number in the old and the new file:
 * `{ path, oldPath, lines: [{ kind: 'hunk'|'ctx'|'add'|'del'|'note', text, old?, new? }] }`.
 * A new file's old path and a deleted file's new path are /dev/null in the diff: the other name is used.
 */
export function parseDiff(diff) {
  const files = [];
  let f;
  let oldN = 0;
  let newN = 0;
  // what is left of the hunk read now: its lines are the file's, whatever they start with
  let leftOld = 0;
  let leftNew = 0;
  // (git writes a name with a quote, a backslash or a tab in quotes, those as escapes)
  const ESC = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 };
  const plain = (p) => (/^".*"$/.test(p) ? p.slice(1, -1).replace(/\\(?:([0-7]{3})|(.))/g, (_, n, c) => (n || ESC[c] ? String.fromCharCode(n ? parseInt(n, 8) : ESC[c]) : c)) : p);
  const strip = (p) => plain(p).replace(/^[ab]\//, '');
  // (a CR alone is inside its line, as for git: counted as a line of its own, the last ones of the hunk were lost)
  const all = String(diff ?? '').replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i < all.length; i++) {
    const raw = all[i];
    // the next file (no line of a hunk begins without its sign): whatever this one still lacked
    if (raw.startsWith('diff --git ')) leftOld = leftNew = 0;
    if (leftOld > 0 || leftNew > 0) {
      if (raw.startsWith('+')) {
        f.lines.push({ kind: 'add', text: raw.slice(1), new: newN++ });
        leftNew--;
      } else if (raw.startsWith('-')) {
        f.lines.push({ kind: 'del', text: raw.slice(1), old: oldN++ });
        leftOld--;
      } else if (raw.startsWith('\\')) f.lines.push({ kind: 'note', text: raw });
      else {
        f.lines.push({ kind: 'ctx', text: raw.slice(1), old: oldN++, new: newN++ });
        leftOld--;
        leftNew--;
      }
      continue;
    }
    if (raw.startsWith('\\') && f) {
      f.lines.push({ kind: 'note', text: raw });
      continue;
    }
    const g = /^diff --git (.+) ("b\/(?:[^"\\]|\\.)*")$/.exec(raw) ?? /^diff --git ("a\/(?:[^"\\]|\\.)*"|a\/.+?) (b\/.+)$/.exec(raw);
    if (g) {
      files.push((f = { path: strip(g[2]), oldPath: strip(g[1]), lines: [] }));
      continue;
    }
    // a file's header: --- then +++
    if (raw.startsWith('--- ') && (all[i + 1] ?? '').startsWith('+++ ')) {
      if (!f || f.lines.length) files.push((f = { path: '', oldPath: '', lines: [] }));
      const o = raw.slice(4).trim().split('\t')[0];
      const n = all[i + 1].slice(4).trim().split('\t')[0];
      if (o !== '/dev/null') f.oldPath = strip(o);
      f.path = n === '/dev/null' ? f.oldPath || f.path : strip(n);
      if (!f.oldPath) f.oldPath = f.path;
      i++;
      continue;
    }
    const hk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(raw);
    if (hk && f) {
      oldN = Number(hk[1]);
      newN = Number(hk[3]);
      leftOld = hk[2] === undefined ? 1 : Number(hk[2]);
      leftNew = hk[4] === undefined ? 1 : Number(hk[4]);
      f.lines.push({ kind: 'hunk', text: raw });
    }
    // anything else between files (index, mode, new file, Binary files …) is the header
  }
  return files.filter((x) => x.path);
}

// ---------- Jira wiki markup ----------

/** Jira inline markup turned into Markdown's, so one inline reader serves both. */
function jiraInline(s) {
  return s
    .replace(/\{\{([^}\n]+?)\}\}/g, (_, c) => `\`${c}\``)
    .replace(/\[([^|\]\n]+)\|(https?:\/\/[^\]\s]+)\]/g, '[$1]($2)')
    .replace(/\[(https?:\/\/[^\]\s]+)\]/g, '$1')
    .replace(/(^|[\s(])\*(\S[^*\n]*?\S|\S)\*(?=[\s).,;:!?]|$)/g, '$1**$2**');
}

/** A Jira issue description (wiki markup) as the same blocks parseMarkdown gives. */
export function parseJira(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let para = [];
  const flush = () => {
    if (para.length) blocks.push({ k: 'p', text: para.join('\n') });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const code = /^\s*\{(code|noformat)(?::([^}]*))?\}(.*)$/.exec(l);
    if (code) {
      flush();
      const close = new RegExp(`\\{${code[1]}\\}`);
      const body = [];
      let first = code[3];
      // {code}one line{code}
      if (close.test(first)) {
        body.push(first.slice(0, first.search(close)));
      } else {
        if (first.trim()) body.push(first);
        for (i++; i < lines.length && !close.test(lines[i]); i++) body.push(lines[i]);
        if (i < lines.length) {
          first = lines[i].slice(0, lines[i].search(close));
          if (first.trim()) body.push(first);
        }
      }
      const src = body.join('\n');
      const named = code[1] === 'code' ? normLang((code[2] ?? '').split('|')[0].replace(/^title=.*/, '')) : '';
      blocks.push({ k: 'code', lang: named || (code[1] === 'code' ? guessLang(src) : ''), code: src });
      continue;
    }
    const hd = /^\s*h([1-6])\.\s+(.*)$/.exec(l);
    if (hd) {
      flush();
      blocks.push({ k: 'h', level: Number(hd[1]), text: jiraInline(hd[2]) });
      continue;
    }
    if (/^\s*\|\|/.test(l)) {
      flush();
      const head = l.trim().replace(/^\|\||\|\|$/g, '').split('||').map((c) => jiraInline(c.trim()));
      const rows = [];
      while (/^\s*\|[^|]/.test(lines[i + 1] ?? '')) rows.push(tableRow(lines[++i]).map(jiraInline));
      blocks.push({ k: 'table', head, rows });
      continue;
    }
    const li = /^\s*([*#-]+)\s+(.*)$/.exec(l);
    if (li && !/^\*[^*\s].*\*\s*$/.test(l.trim())) {
      flush();
      const ordered = li[1].endsWith('#');
      const items = [];
      for (; i < lines.length; i++) {
        const m = /^\s*([*#-]+)\s+(.*)$/.exec(lines[i]);
        if (!m || m[1].endsWith('#') !== ordered) break;
        items.push({ text: jiraInline(m[2]), depth: Math.min(3, m[1].length - 1) });
      }
      i--;
      blocks.push({ k: ordered ? 'ol' : 'ul', items });
      continue;
    }
    if (/^\s*bq\.\s/.test(l)) {
      flush();
      blocks.push({ k: 'quote', text: jiraInline(l.replace(/^\s*bq\.\s/, '')) });
      continue;
    }
    if (/^\s*----\s*$/.test(l)) {
      flush();
      blocks.push({ k: 'hr' });
      continue;
    }
    if (!l.trim()) {
      flush();
      continue;
    }
    para.push(jiraInline(l));
  }
  flush();
  return blocks;
}
