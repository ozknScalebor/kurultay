

/** What a model is asked to do, by request purpose. */
const PURPOSE: Array<[RegExp, string]> = [
  [/^plan\.draft$/, 'drafting a plan'],
  [/^plan\.judge$/, 'comparing the plan drafts'],
  [/^localize\.files$/, 'finding the files to change'],
  [/^localize\.elements$/, 'finding the functions to change'],
  [/^council\.review$/, 'reviewing the candidates'],
  [/^requirements$/, 'checking the result against the task'],
  [/^ask$/, 'answering the question'],
  [/^ask\.chair$/, 'merging the answers'],
  [/^condense$/, 'compacting the conversation'],
  [/^summary\.file$/, 'summarising files'],
  [/^summary\.module$/, 'summarising modules'],
  [/^summary\.architecture/, 'writing the architecture document'],
  [/^analyze\.notes$/, 'writing project notes'],
  [/^analyze\.flows/, 'documenting the main flows'],
  [/^toolshim$/, 'repairing a tool call'],
];

export function describePurpose(purpose: string): string {
  return PURPOSE.find(([re]) => re.test(purpose))?.[1] ?? purpose;
}

const base = (p: unknown) => String(p ?? '').split(/[\\/]/).filter(Boolean).pop() ?? '';
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/** Human description of a tool call ("editing Foo.java", "running `ctest`"). */
export function describeTool(tool: string, args: Record<string, unknown> = {}): string {
  const path = base(args.path ?? args.file ?? args.target);
  switch (tool) {
    case 'read_file':
      return `reading ${path || 'a file'}`;
    case 'write_file':
      return `writing ${path || 'a file'}`;
    case 'edit_file':
    case 'replace_lines':
    case 'rename_symbol':
    case 'apply_patch':
    case 'replace_in_file':
      return `editing ${path || 'a file'}`;
    case 'delete_file':
      return `deleting ${path || 'a file'}`;
    case 'list_dir':
    case 'list_files':
      return `browsing ${String(args.path ?? '.') || '.'}`;
    case 'search':
    case 'grep':
    case 'search_code':
    case 'find_symbol':
    case 'find_definition':
    case 'find_references':
      return `searching "${clip(String(args.query ?? args.pattern ?? args.name ?? args.symbol ?? ''), 30)}"`;
    case 'run_command':
    case 'shell':
      return `running \`${clip(String(args.command ?? args.cmd ?? ''), 40)}\``;
    case 'repo_map':
      return 'looking at the repository map';
    case 'skill':
    case 'skill_file':
      return `loading skill ${clip(String(args.name ?? ''), 24)}`.trim();
    case 'run_tests':
      return 'running the tests';
    case 'build':
      return 'building';
    case 'finish':
    case 'done':
      return 'finishing up';
    default:
      return tool.replace(/_/g, ' ');
  }
}
