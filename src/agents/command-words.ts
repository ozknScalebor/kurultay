/**
 * Which words of a command are places it works on (command-guard.ts). Beside them stand patterns, the program of a sed or
 * an awk, a text for a file – and one of those can look like a path: "/^import/d", "/api/v1", "// generated".
 */

/** a word of a command line as the name of a program: without its folder and its ending */
export const programOf = (word: string): string => (word.split(/[\\/]/).pop() ?? '').replace(/\.(exe|cmd|bat|ps1)$/i, '');

const SED = /^g?sed$/;
const AWK = /^[gmn]?awk$/;

/**
 * Options that have a value, and so a word that is no place: `value` (of one letter: in the next word, or glued to it),
 * `glued` (only so: `sed -i.bak`), `long`. Of these `looked` and `looks` say what is looked for, or what is done: then the
 * first word is none of that.
 */
interface Options { of: RegExp; value: string; glued: string; looked: string; long: RegExp; looks: RegExp }
const OPTIONS: Options[] = [
  { of: /grep$/, value: 'efABCmdD', glued: '', looked: 'ef', long: /^--(include|exclude|exclude-dir|max-count|context|after-context|before-context)$/, looks: /^--(regexp|file)(=|$)/ },
  { of: /^rg$/, value: 'efABCmgtTjMrEd', glued: '', looked: 'ef', long: /^--(glob|iglob|type|type-not|max-count|max-depth|replace|context|after-context|before-context|sort|encoding)$/, looks: /^--(regexp|file)(=|$)/ },
  { of: SED, value: 'efl', glued: 'i', looked: 'ef', long: /^--line-length$/, looks: /^--(expression|file)(=|$)/ },
  { of: AWK, value: 'fFvWE', glued: '', looked: 'fE', long: /^--(assign|field-separator)$/, looks: /^--(file|exec)(=|$)/ },
  { of: /^(perl|ruby)$/, value: 'eEIC', glued: 'iMmxr', looked: 'eE', long: /^(?!)/, looks: /^(?!)/ },
];
/** … of PowerShell's, each a word */
const LISTING = /^(get-childitem|gci|ls|dir|get-item|gi)$/i;
const LISTING_VALUE = /^-(filter|include|exclude|depth|attributes)$/i;

/** the places a command names: no options, no values of them, nor the pattern or program its first word is */
export function placesOf(all: string[]): string[] {
  const words = programOf(all[0] ?? '') === 'git' && all[1] === 'grep' ? all.slice(1) : all;
  const verb = programOf(words[0] ?? '');
  if (verb === 'find') return foundIn(words);
  const has = OPTIONS.find((o) => o.of.test(verb));
  const places: string[] = [];
  // (`rg --files` lists them, and looks for nothing)
  let told = !has || words.includes('--files');
  for (let i = 1; i < words.length; i++) {
    const a = words[i];
    if (a === '--') { places.push(...words.slice(i + 1)); break; }
    if (!a.startsWith('-')) places.push(a);
    else if (!has) { if (LISTING.test(verb) && LISTING_VALUE.test(a)) i++; }
    else if (a.startsWith('--')) {
      if (has.looks.test(a)) told = true;
      if (has.long.test(a) || (has.looks.test(a) && !a.includes('='))) i++;
    } else {
      // (`-rle'x'`: letters in one word, as far as the first that has a value)
      const at = [...a].findIndex((c, n) => n > 0 && (has.value + has.glued).includes(c));
      if (at < 0) continue;
      if (has.looked.includes(a[at])) told = true;
      if (at < a.length - 1) continue;
      // (a sed of a Mac takes the ending of a copy it keeps in a word of its own: -i '' or -i .bak)
      if (has.value.includes(a[at]) || (SED.test(verb) && /^(\.[\w.-]+)?$/.test(words[i + 1] ?? '-'))) i++;
    }
  }
  return told ? places : places.slice(1);
}

/** the places whose files a command names, one by one, for the next one (`find x`, `grep -l y x`, `ls x/*`) – not what stands in a file, nor bare names */
export function filesNamed(words: string[]): string[] {
  const verb = programOf(words[0] ?? '');
  const option = (x: RegExp): boolean => words.some((a) => x.test(a));
  if (/^(echo|printf)$/.test(verb)) return words.slice(1).filter((a) => !a.startsWith('-'));
  if (verb === 'ls') return placesOf(words).filter((a) => /[*?[]/.test(a) || option(/^-\w*d/));
  return verb === 'find' || (/^[efz]?grep$/.test(verb) && option(/^(-\w*[lL]|--files-with(out)?-match(es)?$)/)) || (verb === 'rg' && option(/^(-\w*l|--files)/)) ? placesOf(words) : [];
}

/** the words a command is run with when an xargs (`by`) gives it this file */
export function givenTo(run: string[], file: string, by: string[]): string[] {
  const i = by.findIndex((a) => /^-I/.test(a));
  const mark = i < 0 ? undefined : by[i].slice(2) || by[i + 1];
  const line = /^(ba|z|da)?sh$/.test(programOf(run[0] ?? '')) ? run.map((a) => a.replace(/\$(\{[\d@*]\}|[\d@*])/g, () => file)) : run;
  return mark ? line.map((a) => a.replaceAll(mark, () => file)) : [...line, file];
}

/** does it change the files it names in their place (`sed -i`, `perl -pi`) */
export const editsInPlace = (words: string[]): boolean => {
  const verb = programOf(words[0] ?? '');
  const option = SED.test(verb) ? /^(-[nErsuzb]*i|--in-place)/ : /^(perl|ruby)$/.test(verb) ? /^-[0-9aclnpsw]*i/ : undefined;
  return !!option && words.some((a) => option.test(a));
};

/** the folders a find looks in: what stands before its first condition */
function foundIn(words: string[]): string[] {
  // (options of its own stand before them: -L, GNU's -O3, a Mac's -E -x)
  let from = 1;
  while (/^-([HLPEXdsx]+|O\d|D.*|f|-)$/.test(words[from] ?? '')) from += words[from] === '-D' ? 2 : 1;
  const rest = words.slice(from);
  const end = rest.findIndex((a) => /^[-(!]/.test(a));
  const places = end < 0 ? rest : rest.slice(0, end);
  return places.length ? places : ['.'];
}

/** the commands a find runs for what it finds, each as its words */
export function runByFind(words: string[]): string[][] {
  const runs: string[][] = [];
  for (let i = 1; i < words.length; i++) {
    if (!/^-(exec|ok)(dir)?$/.test(words[i])) continue;
    const from = ++i;
    while (i < words.length && words[i] !== ';' && !(words[i] === '+' && words[i - 1] === '{}')) i++;
    runs.push(words.slice(from, i));
  }
  return runs;
}

/** the command an xargs runs, as its words: none, it says them */
export function runByXargs(words: string[]): string[] {
  const at = words.findIndex((a, i) => i > 0 && !a.startsWith('-') && !/^-[nIPdLsaE]$/.test(words[i - 1]));
  return at < 0 ? [] : words.slice(at);
}

/** options of PowerShell's commands whose next word is none of the places (a text, a pattern, how it goes on after an error) */
const VALUES = /^-(value|inputobject|itemtype|type|encoding|target|width|stream|delimiter|filter|include|exclude|credential|erroraction|ea|warningaction|wa|errorvariable|ev|outvariable|ov|depth)$/i;

/** where the list that begins at i ends: "a", "b" – each in a word, its commas at one of them or alone */
function listEnd(words: string[], i: number): number {
  while (i + 1 < words.length && (words[i].endsWith(',') || words[i + 1].startsWith(','))) i++;
  return i;
}

/** the words behind a PowerShell command that are no options and no values of them */
export function plainWords(words: string[]): string[] {
  const plain: string[] = [];
  for (let i = 1; i < words.length; i++) {
    if (VALUES.test(words[i])) i = listEnd(words, i + 1);
    else if (!words[i].startsWith('-')) plain.push(words[i]);
  }
  return plain;
}

/** the files a PowerShell command writes: not the text it puts into them */
export function filesWritten(words: string[]): string[] {
  if (!/^(set|add)-content$/i.test(programOf(words[0]))) return plainWords(words);
  // the one it names with -Path, or the first: one word, or a list – the rest is the text
  const from = words.findIndex((a) => /^-(path|literalpath|pspath|lp)$/i.test(a)) + 1;
  const named = from ? words.slice(from) : plainWords(words);
  return named.slice(0, listEnd(named, 0) + 1);
}

/** the folder a copy is told to write into with an option (`cp -t out`, `Copy-Item -Destination out`); none: its last word */
export function copiedInto(words: string[]): string[] {
  const verb = programOf(words[0] ?? '').toLowerCase();
  // (folders it only makes)
  if (verb === 'install' && words.some((a) => /^(-\w*d|--directory)$/.test(a))) return words.slice(1).filter((a) => !a.startsWith('-'));
  const option = /^(copy|copy-item|cpi|cp)$/.test(verb) ? /^-des[a-z]*(?::(.*))?$/i : /^$/;
  // (-Path and -LiteralPath are PowerShell's)
  const unix = /^(cp|mv|ln|install)$/.test(verb) ? /^(?:-(?!(?:[pP]|[lL]iteralP)ath$)[abdDfHilLnpPrRsTuvxZ]*t|--target-directory=?)(.+)?$/ : /^$/;
  return words.slice(1).flatMap((a, i) => { const m = option.exec(a || ' ') ?? unix.exec(a || ' '); return m ? [m[1] || (words[i + 2] ?? '')] : []; });
}

const LOOKS = /^(@|ls|dir|ll|cat|type|head|tail|less|more|grep|egrep|rg|findstr|wc|sort|uniq|cut|tree|stat|file|du|pwd|echo|printf|test|\[|\[\[|true|false|which|where|exit|fi|done|esac|nl|diff|cmp|comm|jq|strings|javap|basename|dirname|realpath|readlink|get-childitem|gci|get-content|gc|get-location|select-string|sls|write-output|write-host|get-item|gi|test-path|resolve-path|split-path|join-path|get-filehash|get-command|(select|where|sort|group|measure|compare)-object|select|measure|format-(table|list|wide)|ft|fl|out-(string|null|host)|convert(to|from)-(json|csv)|\$_.*)$/i;
/** … of an archive: only what it holds */
const LOOKS_INTO = /^(unzip -\w*[lpZ]\w*|(jar|tar) (-?t\w*|--list))(\s|$)/;

/** a command that only looks, so it may run in a folder outside the work tree, too (after a cd) */
export function onlyLooks(words: string[]): boolean {
  const verb = programOf(words[0] ?? '');
  const line = [verb, ...words.slice(1)].join(' ');
  if (LOOKS.test(verb) || LOOKS_INTO.test(line)) return true;
  // (what is done in a loop is judged by itself)
  if (/^(for|read|select|case)$/.test(verb)) return true;
  if (verb === 'xargs') return onlyLooks(runByXargs(words));
  if (SED.test(verb)) return !editsInPlace(words);
  if (AWK.test(verb)) return !/>|\||system\s*\(|-i\s*inplace/.test(line);
  return verb === 'find' && !words.some((a) => /^-(ok(dir)?|delete|fprint0?|fprintf|fls)$/.test(a)) && runByFind(words).every(onlyLooks);
}
