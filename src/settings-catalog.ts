/**
 * Every setting a user may change, described once: where it lives in settings.json, its
 * default, what it means and which values it takes. settings.json is written from it (every
 * setting with its default), and the desktop app's settings screen shows it – with an ⓘ that
 * explains each field to someone who does not know the feature.
 *
 * Values are stored in settings.json in the units Kurultay uses (milliseconds…); `scale` says
 * how many stored units one screen unit is (seconds on the screen, ms in the file: 1000).
 *
 * Sentinels: an empty text means "not set" (the built-in default applies), "auto" and 0 mean
 * "decided by Kurultay" where the field says so.
 */

export type SettingType = 'number' | 'boolean' | 'enum' | 'text' | 'list' | 'json';

export interface SettingOption {
  value: string;
  label: string;
  help: string;
}

export interface SettingDef {
  /** dotted path in settings.json */
  path: string;
  /** settings screen tab */
  tab: 'models' | 'agents' | 'jira' | 'gitlab' | 'general';
  /** card on that tab */
  section: string;
  label: string;
  type: SettingType;
  /** stored value (in the file's units) */
  default: unknown;
  /** what the field does, in plain words */
  help: string;
  /** what may be written in it (shown under "Values") */
  values?: string;
  /** unit shown on the screen */
  unit?: string;
  /** stored units per screen unit (ms ↔ s: 1000) */
  scale?: number;
  min?: number;
  max?: number;
  step?: number;
  options?: SettingOption[];
  /** example shown as the placeholder */
  example?: string;
  /** a setting for special cases: in settings.json (and found by the search), not in the screen's cards */
  advanced?: boolean;
}

const s = 1000;
const min = 60_000;

/** where the desktop app finds its updates (Kurultay.json, Kurultay.exe next to it) */
export const UPDATE_URL = 'https://argejira02.arge2004.com.tr/download/attachments/144161681/Kurultay.json';


/** the agents as the settings offer them: two are in the package (their versions are in agents.lock.json), one the person installs */
const AGENT_OPTIONS: SettingOption[] = [
  { value: 'opencode', label: 'OpenCode', help: 'The default. A coding agent with its own tools for reading, editing, searching and running commands; it resumes its sessions.' },
  { value: 'qwen', label: 'Qwen Code', help: 'A coding agent made for the Qwen coder models; it runs on the Node.js inside Kurultay.' },
  { value: 'claude', label: 'Claude Code', help: 'Not part of Kurultay: the Claude Code installed on this computer, working with your models – it needs no account. Its own instructions are long: a model with a window of 32K tokens or more suits it.' },
];

/**
 * Settings of earlier versions that belonged to Kurultay's own agent (its loop, tools, index,
 * analysis and checks): the bundled agents do that work now. They are not read; the desktop app
 * drops them from settings.json when it saves, and says so once.
 */
export const OBSOLETE_SETTINGS = ['orchestrator', 'tools', 'index', 'embeddings', 'lsp', 'llm.samplingPresets', 'llm.microcompactAt', 'llm.compactAt', 'llm.stickyFailover', 'llm.hedge', 'llm.hedgeMinMs', 'jira.analyze', 'jira.reanalyzeFiles', 'skills.maxPreload', 'verify.timeoutMs', 'verify.fromPipeline', 'verify.fromBuildSystem', 'verify.fixFailures', 'verify.earlyBaseline', 'verify.pipelineFile', 'verify.variables'];

export const SETTINGS_CATALOG: SettingDef[] = [
  // ---------------------------------------------------------------- models: requests
  { path: 'llm.answerWaitMs', tab: 'models', section: 'Model requests', label: 'Wait for an answer', type: 'number', default: 600_000, unit: 'min', scale: min, min: 1,
    help: 'In sessions, reviews and Jira works: how long a model may be silent, before its answer or in the middle of it. Then you are asked how to go on, and an Auto Jira issue goes on with another model.',
    values: 'Minutes, at least 1. Never shorter than the two times for small requests below.' },
  { path: 'llm.firstTokenTimeoutMs', tab: 'models', section: 'Model requests', label: 'First token (small requests)', type: 'number', default: 180_000, unit: 's', scale: s, min: 0,
    help: 'Small requests are those beside the work, such as a title: how long a model may take to start answering one (its first word, reasoning or tool call). For the work itself see "Wait for an answer".',
    values: 'Seconds. 0 turns the check off. Long prompts get extra time on top (see "Extra time per prompt token").' },
  { path: 'llm.prefillMsPerToken', tab: 'models', section: 'Model requests', label: 'Extra time per prompt token', type: 'number', default: 2, unit: 'ms', min: 0,
    help: 'A long prompt takes the server time to read before the first token. This much time per prompt token is added to "First token (small requests)".',
    values: 'Milliseconds per token, e.g. 2 adds 60 s for a 30 000-token prompt. 0: no extra time.' },
  { path: 'llm.idleTimeoutMs', tab: 'models', section: 'Model requests', label: 'Silence (small requests)', type: 'number', default: 90_000, unit: 's', scale: s, min: 0,
    help: 'Once a model has started answering a small request, how long its answer may stop flowing before the request is cut. For the work itself see "Wait for an answer".',
    values: 'Seconds. 0 turns the check off.' },
  { path: 'llm.timeoutMs', tab: 'models', section: 'Model requests', label: 'Total time per request', type: 'number', default: 600_000, unit: 'min', scale: min, min: 0,
    help: 'Upper limit for one answer of a model, from sending the request to the last token.',
    values: 'Minutes.' },
  { path: 'llm.timeoutRetries', tab: 'models', section: 'Model requests', label: 'Retries on the same model', type: 'number', default: 0, min: 0, step: 1,
    help: 'After a timeout, try the same model this many more times before moving to another model.',
    values: 'A whole number. 0: move to another model at once (recommended when there are backups).' },
  { path: 'llm.timeoutCooldownMs', tab: 'models', section: 'Model requests', label: 'Rest after a timeout', type: 'number', default: 120_000, unit: 's', scale: s, min: 0,
    help: 'A model that timed out is not used for this long by any agent. It doubles each time the model times out again (at most ×8).',
    values: 'Seconds. 0: no rest.' },
  { path: 'llm.quickStructured', tab: 'models', section: 'Model requests', label: 'Short answers without thinking', type: 'boolean', default: true,
    help: 'Reasoning models answer short structured questions (summaries, plans, where the code is) without their hidden thinking – in seconds instead of minutes. Coding keeps thinking.',
    values: 'On / Off.' },

  // ---------------------------------------------------------------- jira
  { path: 'jira.intervalMinutes', tab: 'jira', section: 'Jira work', label: 'Look at Jira every', type: 'number', default: 5, unit: 'min', min: 1,
    help: 'For `kurultay jira --watch` on the command line: how often it looks for issues assigned to you that mention it, and at the merge requests\' pipelines. The app does not look for work by itself – it works on what you Run or queue; the pipelines of its merge requests it asks for with each read of the list and every 5 minutes.',
    values: 'Minutes.' },
  { path: 'jira.pollSeconds', tab: 'jira', section: 'Jira work', label: 'Read the running issue every', type: 'number', default: 30, unit: 's', min: 1,
    help: 'While an issue is being worked on, how often it is read again: a changed description or a new comment with the mention reaches the running work at once.',
    values: 'Seconds.' },
  { path: 'jira.maxWaitMinutes', tab: 'jira', section: 'Jira work', label: 'Wait for the models', type: 'number', default: 120, unit: 'min', min: 0,
    help: 'When no model answers, keep trying this long; then the issue is paused with a comment, the next issue goes on, and this one continues later from where it stopped.',
    values: 'Minutes.' },
  { path: 'jira.retryMinutes', tab: 'jira', section: 'Jira work', label: 'Try the models again every', type: 'number', default: 5, unit: 'min', min: 1,
    help: 'While no model answers, the longest pause between two tries.',
    values: 'Minutes.' },
  { path: 'jira.comment', tab: 'jira', section: 'Jira work', label: 'Write comments on the issue', type: 'boolean', default: true,
    help: 'The result (merge request link, build/test result, pipeline result, a pause or an error) is written as a comment under the issue.',
    values: 'On / Off.' },
  { path: 'jira.describeBranch', tab: 'jira', section: 'Jira work', label: 'Name the branch after the work', type: 'boolean', default: false,
    help: 'A model writes a few English words for the work: they end the branch name (kurultay/ABC-12-show-threat-id-column) and the commit and merge request get a Conventional Commits title (feat/fix…).',
    values: 'On / Off (Off: the branch is as Settings › Git › Branch of a Jira issue says, and the title is the issue summary).' },
  { path: 'jira.transition', tab: 'jira', section: 'Jira work', label: 'Move the issue to', type: 'text', default: '', example: 'In Review',
    help: 'After the merge request is opened, move the issue to this status (or use this transition).',
    values: 'A status or transition name of your Jira workflow, e.g. "In Review". Empty: the issue stays where it is.' },
  { path: 'jira.jql', tab: 'jira', section: 'Jira work', label: 'Own Jira query (JQL)', type: 'text', default: '', example: 'project = ABC AND assignee = currentUser()',
    help: 'Replaces the built-in query that finds the issues to work on. Only issues whose description contains the mention are taken either way.',
    values: 'A JQL query. Empty: assignee = currentUser() AND description ~ "kurultay" AND statusCategory != Done.' },
  { path: 'jira.repos', tab: 'jira', section: 'Jira work', label: 'Repository per Jira project', type: 'json', default: {}, example: '{"ABC": "https://gitlab.company.local/team/app.git", "*": "https://gitlab.company.local/team/other.git"}',
    help: 'The repository that is chosen already in the window of Run and Queue for the issues of a Jira project – you can take another one there. On the command line (kurultay jira) the work is done in it, unless the description names one with @kurultay{repo:<url>}.',
    values: 'A JSON object: Jira project key → repository URL; "*" for every other project. {} = none.' },

  // ---------------------------------------------------------------- gitlab
  { path: 'gitlab.followMrComments', tab: 'gitlab', section: 'Merge request', label: 'Follow the comments', type: 'boolean', default: true,
    help: 'After a merge request is opened, every later look at Jira reads its comments. An unresolved thread (a comment on a line, or a started thread) – or a plain comment with the mention – is handed to the agent on the same branch. When a commit addresses it, Kurultay answers the thread with the commit and resolves it; when nothing needed to change, it answers why and leaves the thread open. A merged or closed merge request is no longer followed.',
    values: 'On / Off. Needs the access token (scope api).' },
  { path: 'gitlab.cleanMerged', tab: 'gitlab', section: 'Merge request', label: 'Clean up when merged', type: 'boolean', default: true,
    help: 'When the merge request of an issue\'s work is merged, its work tree goes by itself – with its conversation, its saved progress and the agents\' folders for it – and the issue\'s branch in the local repository, when nothing on it is left out of what was merged. Only when everything in the work tree is in what was merged: changes not committed, or commits that are not in the merge request, keep it, and the issue says why (Clean removes it). The shared clone of the repository and its skills stay: other issues use them. Work done In project is not touched. The branch on the server goes with the merge (Kurultay opens its merge requests with delete source branch).',
    values: 'On / Off. Needs the access token (scope api or read_api); looked at with every read of the Jira list and every 5 minutes.' },
  { path: 'gitlab.followPipeline', tab: 'gitlab', section: 'Merge request', label: 'Follow the pipeline', type: 'boolean', default: true,
    help: 'After a merge request is opened, the server is asked how its CI pipeline ended – when the Jira list is read and every 5 minutes; nothing waits for it. Passed: a comment on the issue. Failed because of the change: the issue waits, and its next Run fixes it on the same branch (kurultay jira --watch does it by itself). In the app this is for work done in Auto; in Manual the pipeline is yours. Failed because of the environment (runner, network, a dependency), or failing on the target branch too: only a comment. No pipeline after 15 minutes: no longer followed.',
    values: 'On / Off. Needs the access token (scope api or read_api).' },
  { path: 'gitlab.pipelineFixRounds', tab: 'gitlab', section: 'Merge request', label: 'Fix rounds for a failing pipeline', type: 'number', default: 2, min: 0, step: 1,
    help: 'How many times Kurultay fixes a pipeline that fails because of its change. After that the failure is left to a person, with the log excerpt as a comment.',
    values: 'A whole number. 0: never fix, only report the failure.' },
  { path: 'gitlab.pipelineWaitMinutes', tab: 'gitlab', section: 'Merge request', label: 'Stop following after', type: 'number', default: 120, unit: 'min', min: 1,
    help: 'A pipeline that has not ended after this long is no longer followed (a comment says so).',
    values: 'Minutes.' },
  { path: 'gitlab.branchPrefix', tab: 'gitlab', section: 'Jira work', label: 'Branch of a Jira issue', type: 'text', default: 'kurultay/{key}', example: 'feature/{key}',
    help: 'The branch Kurultay makes for an issue it works on: {key} is the issue\'s key (kurultay/{key} → kurultay/ABC-12). Auto work pushes this branch; Manual work asks for its name at Create merge request, filled with this, and pushes the name you give.',
    values: 'A branch name with {key} in it (without {key}, the key goes at its end). Empty: kurultay/{key}.' },
  { path: 'gitlab.workDir', tab: 'gitlab', section: 'Jira work', label: 'Clone folder', type: 'text', default: '', example: '~/.kurultay/jira-work',
    help: 'Where the repositories of the Jira work are cloned, with the work tree of every issue.',
    values: 'A folder path. Empty: ~/.kurultay/jira-work.' },
  { path: 'review.language', tab: 'gitlab', section: 'Review', label: 'Language of the comments', type: 'enum', default: 'Turkish',
    options: [
      { value: 'Turkish', label: 'Turkish', help: 'The comments, the closing word and the note on the merge request in Turkish; established terms stay as they are (Blocker, Major, Minor, Nit; race condition, null check).' },
      { value: 'English', label: 'English', help: 'The comments, the closing word and the note on the merge request in English (Blocker, Major, Minor, Nit).' },
    ],
    help: 'The language a review writes its comments, its closing word and its note on the merge request in – the merge request review and the local review (Review, in the rail). Code, names and technical terms stay as they are.',
    values: 'Turkish or English.' },
  { path: 'gitlab.url', tab: 'gitlab', section: 'Merge request', label: 'GitLab address', type: 'text', default: '', example: 'https://gitlab.company.local/gitlab',
    help: 'The base address of GitLab. Settings › Git › GitLab writes it into config.json, which wins over this one; here it is for a settings.json shared by several people.',
    values: 'A URL (https://server/gitlab when GitLab runs under a path). Empty: the server of gitlab.repo.' },



  // ---------------------------------------------------------------- agents: which agent does what
  ...(['session', 'jira', 'review'] as const).map((kind): SettingDef => ({
    path: `agents.${kind}`, tab: 'agents', section: 'Which agent', type: 'enum', default: 'opencode',
    label: { session: 'Project sessions', jira: 'Jira issues', review: 'Reviews' }[kind],
    help: {
      session: 'The agent that works in the sessions of a project: it answers, plans and changes the code. A session keeps the agent it started with.',
      jira: 'The agent that does a Jira issue, with nobody watching: it asks nothing and decides by itself. It can be changed for one run next to the Run button.',
      review: 'The agent that reviews a merge request or a local change: it reads and changes nothing. It can be changed for one review next to its button.',
    }[kind],
    options: AGENT_OPTIONS,
  })),
  { path: 'agents.claudePath', tab: 'agents', section: 'Which agent', label: 'Place of Claude Code', type: 'text', default: '', example: 'C:\\Tools\\claude\\claude.exe',
    help: 'Where the Claude Code of this computer is, when Kurultay does not find it by itself. It is looked for on the PATH and where its installers put it.',
    values: 'The full path of its program (claude.exe on Windows), or the folder it is in. Empty: Kurultay looks for it.' },
  { path: 'agents.jiraModel', tab: 'agents', section: 'Which agent', label: 'Model of the Jira work', type: 'text', default: '', example: 'qwen3-coder-30b',
    help: 'The model the Jira work uses. Another one can be chosen for an issue, beside its Run button (Auto and Manual). A session on Auto takes another model while one is free.',
    values: 'A model name as the server lists it. Empty: Auto – the best model an agent can work with.' },
  { path: 'agents.permissions', tab: 'agents', section: 'Which agent', label: 'Ask before', type: 'enum', default: 'ask-commands',
    help: 'What the agent of a project session asks you before it does it. The Jira work never asks (it works in its own copy of the repository), a review only reads.',
    options: [
      { value: 'ask-commands', label: 'Commands', help: 'Edits in the project folder go ahead; commands and edits elsewhere are asked.' },
      { value: 'ask-all', label: 'Everything', help: 'Every edit and every command is asked.' },
      { value: 'auto', label: 'Nothing', help: 'The agent edits and runs commands without asking. Use it only for a project you can throw away.' },
    ] },

  // ---------------------------------------------------------------- agents: what every agent is told and given
  { path: 'verify.build', tab: 'agents', section: 'For every agent', label: 'Build command (every project)', type: 'text', default: '', example: 'cmake --build build -j',
    help: 'A build command for every project, told to the agent as the way to build. Usually left empty: the agent finds it in the project (its build files, CI pipeline, README) or in a build skill.',
    values: 'A shell command run in the project root. Empty: the agent finds it.' },
  { path: 'verify.test', tab: 'agents', section: 'For every agent', label: 'Test command (every project)', type: 'text', default: '', example: 'ctest --test-dir build --output-on-failure',
    help: 'A test command for every project, told to the agent – usually left empty, like the build command.',
    values: 'A shell command. Empty: the agent finds it.' },
  { path: 'verify.lint', tab: 'agents', section: 'For every agent', label: 'Lint command (every project)', type: 'text', default: '', example: 'npm run lint',
    help: 'An optional lint command, told to the agent with the build and test commands.', values: 'A shell command. Empty: none.' },
  { path: 'skills.includeUser', tab: 'agents', section: 'For every agent', label: 'Skills of your user folder', type: 'boolean', default: true,
    help: 'Also give the agent the skills in ~/.kurultay/skills, ~/.agents/skills and ~/.claude/skills.', values: 'On / Off.' },
  { path: 'skills.paths', tab: 'agents', section: 'For every agent', label: 'More skill folders', type: 'list', default: [],
    help: 'Extra folders or files with skills (SKILL.md) the agent is pointed at.', values: 'One path per line.' },
  { path: 'skills.disabled', tab: 'agents', section: 'For every agent', label: 'Skills not used', type: 'list', default: [],
    help: 'Skills the agent is never pointed at, by name – also when their description matches the task.', values: 'One skill name per line.' },
  { path: 'mcp.servers', tab: 'agents', section: 'For every agent', label: 'MCP servers', type: 'json', default: {}, example: '{"tracker": {"command": "node", "args": ["tracker-mcp.js"]}}',
    help: 'MCP servers (stdio) given to the agent of every session, Jira issue and review, next to Kurultay\'s own. They run on this computer: a server that reaches the internet is your choice.',
    values: 'A JSON object: name → {"command", "args", "env"}. {} = none.' },

  // ---------------------------------------------------------------- general: updates
  { path: 'update.url', tab: 'general', section: 'Updates', label: 'Update file', type: 'text', default: UPDATE_URL, example: UPDATE_URL,
    help: 'The address of Kurultay.json, the small file that says which version is on the download server; Kurultay.exe is next to it. The app reads it when it opens and every 6 hours. A newer version is downloaded, checked (size, SHA-256) and put in the place of the running Kurultay.exe; "Restart now" opens it, otherwise it opens the next time. When the server wants a sign-in, the token in CONFLUENCE_TOKEN (or "update.token") is sent, then the Jira user name with it.',
    values: 'An http(s) address of the JSON file. Empty = no updates.' },
  { path: 'update.check', tab: 'general', section: 'Updates', label: 'Look for updates', type: 'boolean', default: true,
    help: 'Read the update file when the app opens and every 6 hours (the Windows exe only). Off: only "Check now" looks.',
    values: 'On or off.' },
  { path: 'update.token', tab: 'general', section: 'Updates', label: 'Update server token', type: 'text', default: '', advanced: true,
    help: 'The personal access token for the download server when it wants a sign-in. Empty = the CONFLUENCE_TOKEN environment variable. "${NAME}" takes another environment variable.',
    values: 'A token or ${ENV_VAR}. Empty = CONFLUENCE_TOKEN.' },
  { path: 'update.user', tab: 'general', section: 'Updates', label: 'Update server user', type: 'text', default: '', advanced: true,
    help: 'The user name sent with the token when the server does not take the token alone (Basic sign-in). Empty = the Jira user name of config.json.',
    values: 'A user name. Empty = jira.username.' },

  // ---------------------------------------------------------------- general: bug reports
  { path: 'bugs.page', tab: 'general', section: 'Bug reports', label: 'Bug report page', type: 'text', default: '', example: 'https://confluence.company.local/pages/viewpage.action?pageId=144161681',
    help: 'The Confluence page the bug reports go under. The bug button beside Settings writes each bug – its title and description, with Kurultay\'s version, the system and the date – as a row of the table on the page "Kurultay – Bug reports" under it, made the first time. The sign-in is the one of the updates (CONFLUENCE_TOKEN, or "update.token"); the token needs the right to edit pages in that space.',
    values: 'The address of a Confluence page (…/pages/viewpage.action?pageId=…, …/display/SPACE/Title, …/spaces/SPACE/pages/…). Empty = the page the update file is attached to.' },

  // ---------------------------------------------------------------- general: other
  { path: 'stateDir', tab: 'general', section: 'Other', label: 'Project state folder', type: 'text', default: '.kurultay', example: '.kurultay',
    help: 'Where Kurultay keeps what it knows about a project – index, analysis, sessions, the project\'s skills and rules. By default nothing is written into your project: the folder is ~/.kurultay/projects/<project>. A folder Kurultay kept in a project before (.kurultay) is moved there once.',
    values: '.kurultay (the default): ~/.kurultay/projects/<project>. Another folder name: inside each project, under that name. A whole path: the place the project folders are kept in.' },
];

/** Values in settings.json that mean "not set": the built-in default (or Kurultay's choice) applies. */
export function isUnset(def: SettingDef, v: unknown): boolean {
  if (v === undefined || v === null) return true;
  if (typeof v === 'string' && v.trim() === '' && def.type !== 'list') return true;
  return false;
}

export function getPath(o: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((x, k) => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>)[k] : undefined), o);
}

export function setPath(o: Record<string, unknown>, path: string, v: unknown): void {
  const keys = path.split('.');
  let cur = o;
  for (const k of keys.slice(0, -1)) {
    const next = cur[k];
    cur = cur[k] = next && typeof next === 'object' && !Array.isArray(next) ? { ...(next as Record<string, unknown>) } : {};
  }
  cur[keys[keys.length - 1]] = v;
}

export function deletePath(o: Record<string, unknown>, path: string): void {
  const keys = path.split('.');
  let cur: unknown = o;
  for (const k of keys.slice(0, -1)) {
    if (!cur || typeof cur !== 'object') return;
    cur = (cur as Record<string, unknown>)[k];
  }
  if (cur && typeof cur === 'object') delete (cur as Record<string, unknown>)[keys[keys.length - 1]];
}

/**
 * The settings the screen shows: what a user of the app changes. The rest are for special cases –
 * they stay in settings.json with their defaults and the screen's search finds them.
 */
const SHOWN = new Set([
  'llm.answerWaitMs', 'llm.timeoutMs', 'llm.firstTokenTimeoutMs', 'llm.idleTimeoutMs',
  'agents.session', 'agents.jira', 'agents.review', 'agents.claudePath', 'agents.jiraModel', 'agents.permissions',
  'skills.paths', 'mcp.servers',
  'jira.intervalMinutes', 'jira.pollSeconds', 'jira.maxWaitMinutes', 'jira.comment', 'jira.transition', 'jira.jql', 'jira.repos',
  'gitlab.followPipeline', 'gitlab.followMrComments', 'gitlab.cleanMerged', 'gitlab.pipelineFixRounds', 'gitlab.pipelineWaitMinutes', 'review.language',
  'update.url', 'update.check', 'bugs.page',
]);
for (const d of SETTINGS_CATALOG) if (!SHOWN.has(d.path)) d.advanced = true;
