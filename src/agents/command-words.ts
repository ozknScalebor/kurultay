/**
 * Which words of a command are places it works on (command-guard.ts). Beside them stand patterns, the program of a sed or
 * an awk, a text for a file – and one of those can look like a path: "/^import/d", "/api/v1", "// generated".
 */

/** a word of a command line as the name of a program: without its folder and its ending */
export const programOf = (word: string): string => (word.split(/[\\/]/).pop() ?? '').replace(/\.(exe|cmd|bat|ps1)$/i, '');

const SEARCH = /^([efz]?grep|rg)$/;
const SED = /^g?sed$/;
const AWK = /^[gmn]?awk$/;

/** options whose next word is no place: what is looked for (then the first word is none of that), and others */
const LOOKED_FOR: Array<[RegExp, RegExp]> = [[SEARCH, /^(-\w*[ef]|--(regexp|file))$/], [SED, /^(-\w*[ef]|--(expression|file))$/], [AWK, /^(-f|--file)$/], [/^(perl|ruby)$/, /^-\w*[eE]$/]];
const TAKES: Array<[RegExp, RegExp]> = [
  [/grep$/, /^(-[ABCmdD]|--(include|exclude|exclude-dir|max-count|context|after-context|before-context))$/],
  [/^rg$/, /^(-[ABCmgtTjMrE]|--(glob|iglob|type|type-not|max-count|max-depth|replace|context|after-context|before-context|sort|encoding))$/],
  [AWK, /^-[FvW]$/],
  [/^(get-childitem|gci|ls|dir|get-item|gi)$/i, /^-(filter|include|exclude|depth|attributes)$/i],
];

/** the places a command names: no options, no values of them, nor the pattern or program its first word is */
export function placesOf(all: string[]): string[] {
  const words = programOf(all[0] ?? '') === 'git' && all[1] === 'grep' ? all.slice(1) : all;
  const verb = programOf(words[0] ?? '');
  if (verb === 'find') return foundIn(words);
  const lookedFor = LOOKED_FOR.find(([v]) => v.test(verb))?.[1];
  const takes = TAKES.find(([v]) => v.test(verb))?.[1];
  const places: string[] = [];
  // (`rg --files` lists them, and looks for nothing)
  let told = !lookedFor || words.includes('--files');
  for (let i = 1; i < words.length; i++) {
    const a = words[i];
    if (lookedFor?.test(a)) { told = true; i++; }
    else if (takes?.test(a)) i++;
    else if (!a.startsWith('-')) places.push(a);
    else if (lookedFor && !/^-\w+$/.test(a) && /^(-[a-zA-Z]*[ef]\W|--(regexp|file|expression)=)/.test(a)) told = true;
    // (a sed of a Mac takes the ending of a copy it keeps in a word of its own: -i '' or -i .bak)
    else if (SED.test(verb) && /^-\w*i$/.test(a) && /^(\.[\w.-]+)?$/.test(words[i + 1] ?? '-')) i++;
  }
  return told ? places : places.slice(1);
}

/** does it change the files it names in their place (`sed -i`, `perl -pi`) */
export const editsInPlace = (words: string[]): boolean => {
  const verb = programOf(words[0] ?? '');
  const option = SED.test(verb) ? /^(-[nErsuzb]*i|--in-place)/ : /^(perl|ruby)$/.test(verb) ? /^-[0-9aclnpsw]*i/ : undefined;
  return !!option && words.some((a) => option.test(a));
};

/** the folders a find looks in: what stands before its first condition */
function foundIn(words: string[]): string[] {
  const rest = words.slice(1).filter((a) => !/^-[HLP]$/.test(a));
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

/** the files a PowerShell command writes: not the text it puts into them */
export function filesWritten(words: string[]): string[] {
  const places = words.map((a, i) => i > 0 && !a.startsWith('-') && !/^-(value|inputobject|itemtype|type|encoding|target|width|stream|delimiter)$/i.test(words[i - 1]));
  const all = words.filter((_, i) => places[i]);
  if (!/^(set|add)-content$/i.test(programOf(words[0]))) return all;
  // the one it names with -Path, or the first: one word, or a list ("a.txt, b.txt") – the rest is the text
  const from = words.findIndex((a) => /^-(path|literalpath|pspath|lp)$/i.test(a)) + 1;
  const named = from ? words.slice(from) : all;
  const last = named.findIndex((a) => !a.endsWith(','));
  return last < 0 ? named : named.slice(0, last + 1);
}

/** the folder a copy is told to write into with an option (`cp -t out`, `Copy-Item -Destination out`); none: its last word */
export function copiedInto(words: string[]): string[] {
  const verb = programOf(words[0] ?? '').toLowerCase();
  const option = /^(copy|copy-item|cpi|cp)$/.test(verb) ? /^-des[a-z]*(?::(.*))?$/i : /^$/;
  const unix = /^(cp|ln|install)$/.test(verb) ? /^(?:-[abdDfHilLnpPrRsTuvxZ]*t|--target-directory=?)(.+)?$/ : /^$/;
  return words.slice(1).flatMap((a, i) => { const m = option.exec(a || ' ') ?? unix.exec(a || ' '); return m ? [m[1] || (words[i + 2] ?? '')] : []; });
}

const LOOKS = /^(@|ls|dir|ll|cat|type|head|tail|less|more|grep|egrep|rg|findstr|wc|sort|uniq|cut|tree|stat|file|du|pwd|echo|printf|test|\[|\[\[|true|false|which|where|exit|fi|done|esac|nl|diff|cmp|comm|jq|strings|javap|basename|dirname|realpath|readlink|get-childitem|gci|get-content|gc|get-location|select-string|sls|write-output|write-host)$/i;
/** … of an archive: only what it holds */
const LOOKS_INTO = /^(unzip -\w*[lpZ]\w*|(jar|tar) (-?t\w*|--list))(\s|$)/;

/** a command that only looks, so it may run in a folder outside the work tree, too (after a cd) */
export function onlyLooks(words: string[]): boolean {
  const verb = programOf(words[0] ?? '');
  const line = [verb, ...words.slice(1)].join(' ');
  if (LOOKS.test(verb) || LOOKS_INTO.test(line)) return true;
  if (SED.test(verb)) return !editsInPlace(words);
  if (AWK.test(verb)) return !/>|\||system\s*\(|-i\s*inplace/.test(line);
  return verb === 'find' && !words.some((a) => /^-(ok(dir)?|delete|fprint0?|fprintf|fls)$/.test(a)) && runByFind(words).every(onlyLooks);
}
