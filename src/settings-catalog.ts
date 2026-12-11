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
  tab: 'models' | 'jira' | 'gitlab' | 'general';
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

const DENY = [
  '\\brm\\s+-rf\\s+/(\\s|$)',
  '\\bmkfs\\b',
  '\\bdd\\s+if=',
  ':\\(\\)\\s*\\{\\s*:\\|:&\\s*\\};:',
  '\\bshutdown\\b',
  '\\breboot\\b',
  '\\bgit(?:\\s+(?:-[cC]\\s+\\S+|--?[\\w-]+(?:=\\S+)?))*\\s+push\\b',
  '\\bcurl\\b[^|]*\\|\\s*(ba)?sh',
];
const SANDBOX_EXCLUDE = ['.git', '.kurultay', '.svn', '.hg', 'build', 'out', 'target', 'bin', 'obj', 'cmake-build-debug', 'cmake-build-release', '.gradle', '.idea', '.vs', '__pycache__', '.pytest_cache', 'dist', 'coverage'];

export const SETTINGS_CATALOG: SettingDef[] = [
  // ---------------------------------------------------------------- models: requests
  { path: 'llm.firstTokenTimeoutMs', tab: 'models', section: 'Model requests', label: 'First token', type: 'number', default: 180_000, unit: 's', scale: s, min: 0,
    help: 'How long a model may take to start answering (its first word, reasoning or tool call). A model that is silent longer counts as not answering: the request goes to another model and this one is left alone for a while.',
    values: 'Seconds. 0 turns the check off. Long prompts get extra time on top (see "Extra time per prompt token"). Raise it for slow local servers that need long to read a big prompt.' },
  { path: 'llm.prefillMsPerToken', tab: 'models', section: 'Model requests', label: 'Extra time per prompt token', type: 'number', default: 2, unit: 'ms', min: 0,
    help: 'A long prompt takes the server time to read before the first token. This much time per prompt token is added to "First token".',
    values: 'Milliseconds per token, e.g. 2 adds 60 s for a 30 000-token prompt. 0: no extra time.' },
  { path: 'llm.idleTimeoutMs', tab: 'models', section: 'Model requests', label: 'Silence', type: 'number', default: 90_000, unit: 's', scale: s, min: 0,
    help: 'Once a model has started answering, how long its answer may stop flowing before the request is cut and tried on another model.',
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
  { path: 'llm.stickyFailover', tab: 'models', section: 'Model requests', label: 'Stay on the backup model', type: 'boolean', default: true,
    help: 'When the model of a task failed and the agent moved to a backup, the task stays on the backup until it ends.',
    values: 'On: never go back to the failed model in that task. Off: go back to it when it answers again.' },
  { path: 'llm.hedge', tab: 'models', section: 'Model requests', label: 'Backup request for slow steps', type: 'boolean', default: true,
    help: 'A step that takes 2.5× its model\'s usual time is also sent to a similar-speed model; the first answer wins. Two late answers in a row move the agent to the other model.',
    values: 'On / Off. Only works with two or more models.' },
  { path: 'llm.hedgeMinMs', tab: 'models', section: 'Model requests', label: 'Backup request not before', type: 'number', default: 30_000, unit: 's', scale: s, min: 0,
    help: 'A backup request is never sent before a step has taken this long (before the first measured step: 2 minutes).',
    values: 'Seconds.' },
  { path: 'llm.samplingPresets', tab: 'models', section: 'Model requests', label: 'Publisher sampling settings', type: 'boolean', default: true,
    help: 'Known model families (Qwen3-Coder, Devstral, GLM, Kimi…) get the temperature, top_p and top_k their publisher recommends for coding.',
    values: 'On: the recommended settings. Off: Kurultay\'s own temperature for every model.' },
  { path: 'llm.quickStructured', tab: 'models', section: 'Model requests', label: 'Short answers without thinking', type: 'boolean', default: true,
    help: 'Reasoning models answer short structured questions (summaries, plans, where the code is) without their hidden thinking – in seconds instead of minutes. Coding keeps thinking.',
    values: 'On / Off.' },
  { path: 'llm.microcompactAt', tab: 'models', section: 'Model requests', label: 'Clear old tool outputs at', type: 'number', default: 0.6, min: 0.1, max: 1, step: 0.05,
    help: 'When the conversation fills this share of the model\'s context window, old tool outputs (files read, command output) are cleared; the model can read them again.',
    values: 'A share between 0.1 and 1, e.g. 0.6 = 60 %.' },
  { path: 'llm.compactAt', tab: 'models', section: 'Model requests', label: 'Summarise the conversation at', type: 'number', default: 0.85, min: 0.1, max: 1, step: 0.05,
    help: 'At this share of the window the middle of the conversation becomes a hand-over summary, so the agent can go on with a long task.',
    values: 'A share between 0.1 and 1, e.g. 0.85 = 85 %. Keep it above "Clear old tool outputs at".' },

  // ---------------------------------------------------------------- jira
  { path: 'jira.intervalMinutes', tab: 'jira', section: 'Jira work', label: 'Look at Jira every', type: 'number', default: 5, unit: 'min', min: 1,
    help: 'In watch mode, how often Kurultay looks for issues assigned to you that mention it. The merge requests\' pipelines are looked at on the same occasions.',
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
  { path: 'jira.analyze', tab: 'jira', section: 'Jira work', label: 'Analyse the repository', type: 'boolean', default: true,
    help: 'On the first issue of a repository its architecture, file summaries and notes are made once and kept for every later issue – the agent then finds its way faster.',
    values: 'On / Off (Off: the agent works from the code index only).' },
  { path: 'jira.reanalyzeFiles', tab: 'jira', section: 'Jira work', label: 'Analyse again from', type: 'number', default: 30, unit: 'files', min: 1, step: 1,
    help: 'When this many files changed on the target branch since the analysis, the whole analysis is made again; fewer changed files only get new summaries.',
    values: 'A number of files.' },
  { path: 'jira.comment', tab: 'jira', section: 'Jira work', label: 'Write comments on the issue', type: 'boolean', default: true,
    help: 'The result (merge request link, build/test result, pipeline result, a pause or an error) is written as a comment under the issue.',
    values: 'On / Off.' },
  { path: 'jira.describeBranch', tab: 'jira', section: 'Jira work', label: 'Name the branch after the work', type: 'boolean', default: true,
    help: 'A model writes a few English words for the work: the branch is kurultay/ABC-12-show-threat-id-column and the commit and merge request get a Conventional Commits title (feat/fix…).',
    values: 'On / Off (Off: the branch is kurultay/ABC-12 and the title is the issue summary).' },
  { path: 'jira.transition', tab: 'jira', section: 'Jira work', label: 'Move the issue to', type: 'text', default: '', example: 'In Review',
    help: 'After the merge request is opened, move the issue to this status (or use this transition).',
    values: 'A status or transition name of your Jira workflow, e.g. "In Review". Empty: the issue stays where it is.' },
  { path: 'jira.jql', tab: 'jira', section: 'Jira work', label: 'Own Jira query (JQL)', type: 'text', default: '', example: 'project = ABC AND assignee = currentUser()',
    help: 'Replaces the built-in query that finds the issues to work on. Only issues whose description contains the mention are taken either way.',
    values: 'A JQL query. Empty: assignee = currentUser() AND description ~ "kurultay" AND statusCategory != Done.' },
  { path: 'jira.repos', tab: 'jira', section: 'Jira work', label: 'Repository per Jira project', type: 'json', default: {}, example: '{"ABC": "https://gitlab.company.local/team/app.git", "*": "https://gitlab.company.local/team/other.git"}',
    help: 'Which repository an issue is done in when its description does not say it with @kurultay{repo:<url>}.',
    values: 'A JSON object: Jira project key → repository URL; "*" for every other project. {} = none (each issue names its repository).' },

  // ---------------------------------------------------------------- gitlab
  { path: 'gitlab.followPipeline', tab: 'gitlab', section: 'Merge request pipeline', label: 'Follow the pipeline', type: 'boolean', default: true,
    help: 'After a merge request is opened, every later look at Jira asks GitLab how its CI pipeline ended – nothing waits for it. Passed: a comment. Failed because of the change: a fix round on the same branch. Failed because of the environment (runner, network, a dependency), or failing on the target branch too: only a comment. No pipeline after 15 minutes: no longer followed.',
    values: 'On / Off. Needs the access token (scope api or read_api).' },
  { path: 'gitlab.pipelineFixRounds', tab: 'gitlab', section: 'Merge request pipeline', label: 'Fix rounds for a failing pipeline', type: 'number', default: 2, min: 0, step: 1,
    help: 'How many times Kurultay fixes a pipeline that fails because of its change. After that the failure is left to a person, with the log excerpt as a comment.',
    values: 'A whole number. 0: never fix, only report the failure.' },
  { path: 'gitlab.pipelineWaitMinutes', tab: 'gitlab', section: 'Merge request pipeline', label: 'Stop following after', type: 'number', default: 120, unit: 'min', min: 1,
    help: 'A pipeline that has not ended after this long is no longer followed (a comment says so).',
    values: 'Minutes.' },
  { path: 'gitlab.workDir', tab: 'gitlab', section: 'Merge request pipeline', label: 'Clone folder', type: 'text', default: '', example: '~/.kurultay/jira-work',
    help: 'Where the repositories of the Jira work are cloned, with the work tree of every issue.',
    values: 'A folder path. Empty: ~/.kurultay/jira-work.' },
  { path: 'review.language', tab: 'gitlab', section: 'Review', label: 'Language of the comments', type: 'text', default: 'Turkish', example: 'English',
    help: 'The language a merge request review writes its comments and its summary in (Review, in the rail). Code, names and technical terms stay as they are.',
    values: 'A language name: Turkish, English, …' },
  { path: 'gitlab.url', tab: 'gitlab', section: 'Merge request pipeline', label: 'GitLab address', type: 'text', default: '', example: 'https://gitlab.company.local/gitlab',
    help: 'The base address of GitLab, needed only when GitLab runs under a path (https://server/gitlab) – the API address is then not the repository\'s host.',
    values: 'A URL. Empty: taken from the repository URL.' },

  // ---------------------------------------------------------------- general: the agent
  { path: 'orchestrator.defaultMode', tab: 'general', section: 'Agent', label: 'Run mode', type: 'enum', default: 'auto',
    help: 'How many models work on a task.',
    options: [
      { value: 'auto', label: 'auto', help: 'One agent with one model at a time; the other models are backups (recommended).' },
      { value: 'single', label: 'single', help: 'The same as auto.' },
      { value: 'multi', label: 'multi', help: 'Several models at once; race or split is chosen per task.' },
      { value: 'race', label: 'race', help: 'Several models solve the same task; the build, tests and a judge pick the best.' },
      { value: 'split', label: 'split', help: 'The task is split into parts done one after the other.' },
      { value: 'council', label: 'council', help: 'Race with a plan written by three models and reviews by several.' },
    ] },
  { path: 'orchestrator.primaryModel', tab: 'general', section: 'Agent', label: 'Main model', type: 'text', default: '', example: 'qwen3-coder-30b',
    help: 'The model the agent works with. The other models are backups.',
    values: 'A model name as the server lists it (or name@server). Empty: the best coder of the capability probe.' },
  { path: 'orchestrator.maxIterations', tab: 'general', section: 'Agent', label: 'Rounds per task', type: 'number', default: 4, min: 1, step: 1,
    help: 'Most rounds for one task, the first included. A round after the first gets the build/test failures to fix.',
    values: 'A whole number, at least 1.' },
  { path: 'orchestrator.maxStepsPerWorker', tab: 'general', section: 'Agent', label: 'Steps per agent', type: 'number', default: 0, min: 0, step: 1,
    help: 'How many tool calls (read, search, edit, run…) one agent run may make before it is stopped. Without a limit the agent is told how long it has been working and where its steps went; a stuck agent is stopped by the loop checks.',
    values: 'A whole number. 0: no limit.' },
  { path: 'orchestrator.maxConsecutiveErrors', tab: 'general', section: 'Agent', label: 'Failed calls in a row', type: 'number', default: 6, min: 1, step: 1,
    help: 'An agent whose tool calls fail this many times in a row is stopped (it is stuck).',
    values: 'A whole number.' },
  { path: 'orchestrator.subagents', tab: 'general', section: 'Agent', label: 'Explore helper', type: 'boolean', default: true,
    help: 'The agent may hand a broad question about the code (how does X flow, where is Y set and used) to a read-only helper with a fresh context. Only the answer comes back, so the agent\'s own context stays small. At most 4 per agent.',
    values: 'On / Off.' },
  { path: 'orchestrator.subagentSteps', tab: 'general', section: 'Agent', label: 'Steps of a helper', type: 'number', default: 15, min: 1, step: 1,
    help: 'How many tool calls an explore helper may make before it has to answer.',
    values: 'A whole number.' },
  { path: 'orchestrator.testFirst', tab: 'general', section: 'Agent', label: 'Test first', type: 'boolean', default: true,
    help: 'The agent reproduces a bug with a failing test before it fixes it, and leaves tests behind for what it changes.',
    values: 'On / Off.' },
  { path: 'orchestrator.approvePlan', tab: 'general', section: 'Agent', label: 'Approve the plan first', type: 'boolean', default: false,
    help: 'Show the plan and wait for your approval or feedback before any code is written (console and command line).',
    values: 'On / Off. The Jira work never waits for approval.' },
  { path: 'orchestrator.confirmMerge', tab: 'general', section: 'Agent', label: 'Ask before applying', type: 'boolean', default: false,
    help: 'kurultay run asks before the result is written into your project folder. The console and the app always ask unless auto-apply is on.',
    values: 'On / Off.' },
  { path: 'orchestrator.maxTokens', tab: 'general', section: 'Agent', label: 'Token budget per run', type: 'number', default: 0, unit: 'tokens', min: 0, step: 1000,
    help: 'A run stops when it has used this many tokens (prompt + answer); it can be continued later.',
    values: 'A number of tokens. 0: no limit.' },
  { path: 'orchestrator.maxMinutes', tab: 'general', section: 'Agent', label: 'Time budget per run', type: 'number', default: 0, unit: 'min', min: 0,
    help: 'A run stops after this long; it can be continued later.',
    values: 'Minutes. 0: no limit.' },
  { path: 'orchestrator.saveTrajectories', tab: 'general', section: 'Agent', label: 'Keep fine-tuning data', type: 'boolean', default: true,
    help: 'The conversation of every verified task is kept as training data for your own models (sessions/<id>/trajectories.jsonl).',
    values: 'On / Off.' },

  // ---------------------------------------------------------------- general: several models
  { path: 'orchestrator.localize', tab: 'general', section: 'Several models at once (multi modes)', label: 'Find the code first', type: 'boolean', default: true,
    help: 'Before the coders start, the files and functions to change are narrowed down in a few steps (projects with 8+ files).',
    values: 'On / Off.' },
  { path: 'orchestrator.parallelLocalize', tab: 'general', section: 'Several models at once (multi modes)', label: 'Find the code alongside', type: 'boolean', default: true,
    help: 'Short tasks: the coders start at once and the search for the code joins them as a hint.',
    values: 'On / Off.' },
  { path: 'orchestrator.fastPath', tab: 'general', section: 'Several models at once (multi modes)', label: 'Small tasks skip planning', type: 'boolean', default: true,
    help: 'A short task that changes 1–2 files goes straight to the coders without a plan.',
    values: 'On / Off.' },
  { path: 'orchestrator.fastPathMaxFiles', tab: 'general', section: 'Several models at once (multi modes)', label: 'Small task: files at most', type: 'number', default: 6, min: 1, step: 1,
    help: 'Most files a task skipping the plan may touch.',
    values: 'A whole number.' },
  { path: 'orchestrator.planDrafts', tab: 'general', section: 'Several models at once (multi modes)', label: 'Plan drafts', type: 'number', default: 1, min: 1, step: 1,
    help: 'How many models write a plan draft (council mode always asks 3).',
    values: 'A whole number.' },
  { path: 'orchestrator.raceWidth', tab: 'general', section: 'Several models at once (multi modes)', label: 'Candidates in a race', type: 'number', default: 3, min: 1, step: 1,
    help: 'How many models solve the same task in race mode.',
    values: 'A whole number.' },
  { path: 'orchestrator.repeatModels', tab: 'general', section: 'Several models at once (multi modes)', label: 'Sample the best models again', type: 'boolean', default: true,
    help: 'With fewer models than candidates, the best models are asked again – more tries raise the chance that one is right.',
    values: 'On / Off.' },
  { path: 'orchestrator.cascade', tab: 'general', section: 'Several models at once (multi modes)', label: 'Main model first', type: 'boolean', default: true,
    help: 'With build/test commands the main model tries alone first; the race starts only when it fails.',
    values: 'On / Off.' },
  { path: 'orchestrator.crossTest', tab: 'general', section: 'Several models at once (multi modes)', label: 'Cross-test the candidates', type: 'boolean', default: true,
    help: 'Every candidate is run against the tests its rivals wrote to reproduce the issue; the one passing most is the likely right one.',
    values: 'On / Off.' },
  { path: 'orchestrator.councilSize', tab: 'general', section: 'Several models at once (multi modes)', label: 'Reviewers in council', type: 'number', default: 3, min: 1, step: 1,
    help: 'How many models review in council mode.',
    values: 'A whole number.' },
  { path: 'orchestrator.speedBand', tab: 'general', section: 'Several models at once (multi modes)', label: 'Leave out slower models', type: 'number', default: 3, unit: '× slower', min: 0,
    help: 'Models this many times slower than the best one stay out of the steps that wait for everyone (plans, race, reviews); they come in when the fast ones fail.',
    values: 'A factor, e.g. 3. 0: everyone takes part.' },
  { path: 'orchestrator.raceGrace', tab: 'general', section: 'Several models at once (multi modes)', label: 'Grace after the first candidate', type: 'number', default: 0.5, min: 0, step: 0.05,
    help: 'Once one candidate is done, the others get this share of the time it took to finish; slower ones are stopped.',
    values: 'A share, e.g. 0.5 = half its time. 0: wait for all.' },
  { path: 'orchestrator.raceGraceMinSeconds', tab: 'general', section: 'Several models at once (multi modes)', label: 'Grace at least', type: 'number', default: 90, unit: 's', min: 0,
    help: 'The grace period is never shorter than this.', values: 'Seconds.' },
  { path: 'orchestrator.raceGraceVerified', tab: 'general', section: 'Several models at once (multi modes)', label: 'Grace after a verified candidate', type: 'number', default: 0.15, min: 0, step: 0.05,
    help: 'When the first candidate also passed the build and tests, the others get only this share of its time.', values: 'A share.' },
  { path: 'orchestrator.raceGraceVerifiedMinSeconds', tab: 'general', section: 'Several models at once (multi modes)', label: 'Verified grace at least', type: 'number', default: 15, unit: 's', min: 0,
    help: 'The shorter grace is never shorter than this.', values: 'Seconds.' },

  // ---------------------------------------------------------------- general: editing
  { path: 'tools.editFormat', tab: 'general', section: 'Editing', label: 'Edit format', type: 'enum', default: 'auto',
    help: 'How the models change files. The capability probe measures which way works best for each model.',
    options: [
      { value: 'auto', label: 'auto', help: 'What the probe measured best per model (recommended). A model whose edits keep missing is offered line edits by itself.' },
      { value: 'tool', label: 'tool', help: 'edit_file: the model gives the old text and the new text.' },
      { value: 'search_replace', label: 'search_replace', help: 'SEARCH/REPLACE blocks in the answer (models without tool calling).' },
      { value: 'whole', label: 'whole', help: 'The model writes every changed file completely.' },
      { value: 'lines', label: 'lines', help: 'edit_file plus replace_lines (line numbers and the first line\'s text) from the start.' },
    ] },
  { path: 'tools.syntaxCheck', tab: 'general', section: 'Editing', label: 'Compiler check after edits', type: 'enum', default: 'auto',
    help: 'After every edit the file is checked: C/C++ with the compiler (flags from compile_commands.json), Java with javac, or with a language server when one is set up.',
    options: [
      { value: 'auto', label: 'auto', help: 'C, C++ and Java with the compilers on this computer (recommended).' },
      { value: 'off', label: 'off', help: 'No check.' },
    ],
    values: 'For other languages write a map in settings.json, e.g. {".py": "python -m py_compile {file}"}; the screen then shows "custom".' },
  { path: 'tools.syntaxGate', tab: 'general', section: 'Editing', label: 'Edit that breaks the syntax', type: 'enum', default: 'reject',
    help: 'What happens to an edit after which the file no longer compiles because of a syntax error (a missing brace, a stray token). Errors the file already had before the edit are never counted against it.',
    options: [
      { value: 'reject', label: 'reject', help: 'The edit is taken back and the model gets the errors (recommended): broken text never reaches the next steps.' },
      { value: 'warn', label: 'warn', help: 'The edit stays; the model is told the errors.' },
    ] },
  { path: 'tools.javaRelease', tab: 'general', section: 'Editing', label: 'Java version of the projects', type: 'number', default: 0, min: 0, step: 1,
    help: 'Java projects that must stay on an older Java: the compiler check uses javac --release N, so newer language features and APIs are reported.',
    values: 'A Java version, e.g. 8 or 11. 0: the compiler\'s own version.' },
  { path: 'tools.requireReadBeforeEdit', tab: 'general', section: 'Editing', label: 'Read before changing', type: 'boolean', default: true,
    help: 'An existing file must be read before the agent overwrites or deletes it, and again after an edit that did not match.',
    values: 'On / Off.' },
  { path: 'tools.readWindow', tab: 'general', section: 'Editing', label: 'Lines per read', type: 'number', default: 0, unit: 'lines', min: 0, step: 10,
    help: 'How many lines one read_file returns when no range is given.',
    values: 'A number of lines. 0: automatic – 100, and 800 for models with a 64K+ context window.' },
  { path: 'tools.readAhead', tab: 'general', section: 'Editing', label: 'Read-ahead', type: 'boolean', default: true,
    help: 'A read also names where the types and functions the shown code uses are defined – the agent\'s likely next lookup.',
    values: 'On / Off.' },
  { path: 'tools.readCache', tab: 'general', section: 'Editing', label: 'Read cache', type: 'boolean', default: true,
    help: 'Reading the same lines of an unchanged file again returns a short note instead of the whole text.',
    values: 'On / Off.' },
  { path: 'tools.maxToolOutputChars', tab: 'general', section: 'Editing', label: 'Long output to a file from', type: 'number', default: 8000, unit: 'characters', min: 1000, step: 500,
    help: 'Tool output longer than this is saved to .kurultay/tool-output/; the model sees its start and end and can read the rest.',
    values: 'A number of characters.' },
  { path: 'tools.toolOutputPreviewChars', tab: 'general', section: 'Editing', label: 'Shown of a long output', type: 'number', default: 4000, unit: 'characters', min: 500, step: 500,
    help: 'How much of a long output the model sees (split between its start and its end).',
    values: 'A number of characters.' },

  // ---------------------------------------------------------------- general: commands
  { path: 'tools.allowCommands', tab: 'general', section: 'Commands and safety', label: 'Run commands', type: 'boolean', default: true,
    help: 'The agent may run shell commands (build, tests, scripts).',
    values: 'On / Off (Off: the agent can only read and edit).' },
  { path: 'tools.commandTimeoutMs', tab: 'general', section: 'Commands and safety', label: 'Command time limit', type: 'number', default: 600_000, unit: 'min', scale: min, min: 0,
    help: 'A command of the agent that runs longer is stopped, with every process it started.',
    values: 'Minutes.' },
  { path: 'tools.isolation', tab: 'general', section: 'Commands and safety', label: 'Where the agent works', type: 'enum', default: 'direct',
    help: 'Where the agent changes files and where the build, tests and its commands run.',
    options: [
      { value: 'direct', label: 'direct', help: 'In the project folder itself: files change as the agent writes them, commands (git, build, tests) run there, and Discard puts the folder back as it was before the task (recommended).' },
      { value: 'sandbox', label: 'sandbox', help: 'Commands run in copies of the project (.kurultay/sandboxes); the project is written when the work is done. Git commands and build caches do not work in the copies.' },
      { value: 'inplace', label: 'inplace', help: 'Commands run in the project folder with the changes applied only while they run; the project is written when the work is done.' },
    ] },
  { path: 'tools.sandbox.size', tab: 'general', section: 'Commands and safety', label: 'Sandbox copies', type: 'number', default: 4, min: 1, step: 1,
    help: 'How many sandbox copies are kept for parallel work.', values: 'A whole number.' },
  { path: 'tools.sandbox.exclude', tab: 'general', section: 'Commands and safety', label: 'Not copied into sandboxes', type: 'list', default: SANDBOX_EXCLUDE,
    help: 'Folders left out of the sandbox copies (build output, caches, version control).',
    values: 'One folder name per line.' },
  { path: 'tools.sandbox.link', tab: 'general', section: 'Commands and safety', label: 'Linked into sandboxes', type: 'list', default: ['node_modules'],
    help: 'Big folders linked instead of copied.', values: 'One folder name per line.' },
  { path: 'tools.commandPolicy', tab: 'general', section: 'Commands and safety', label: 'Command policy', type: 'enum', default: 'deny',
    help: 'Which commands the agent may run.',
    options: [
      { value: 'deny', label: 'deny', help: 'Everything except the refused patterns below.' },
      { value: 'allow', label: 'allow', help: 'Only commands whose every part (&&, |, ;) matches the built-in allow-list or the allowed patterns.' },
    ] },
  { path: 'tools.denyPatterns', tab: 'general', section: 'Commands and safety', label: 'Refused commands', type: 'list', default: DENY,
    help: 'Commands matching any of these regular expressions are refused.',
    values: 'One regular expression per line, e.g. \\bgit\\s+push\\b.' },
  { path: 'tools.allowPatterns', tab: 'general', section: 'Commands and safety', label: 'Allowed commands', type: 'list', default: [],
    help: 'With policy "allow": extra regular expressions of allowed commands.', values: 'One regular expression per line.' },
  { path: 'tools.allowNetworkCommands', tab: 'general', section: 'Commands and safety', label: 'Agent commands may reach servers', type: 'boolean', default: false,
    help: 'The agent\'s own commands may use curl, wget, ssh, Invoke-WebRequest… The build and test commands and their build tools (Maven, Gradle…) are not affected.',
    values: 'Off (recommended) / On.' },
  { path: 'tools.scrubEnv', tab: 'general', section: 'Commands and safety', label: 'Hide secrets from commands', type: 'boolean', default: true,
    help: 'Environment variables that look secret (*KEY*, *TOKEN*, *SECRET*, *PASSWORD*…) are not passed to the agent\'s commands.',
    values: 'On / Off.' },
  { path: 'tools.envPassthrough', tab: 'general', section: 'Commands and safety', label: 'Passed anyway', type: 'list', default: [],
    help: 'Variables passed to commands although their names look secret.', values: 'One variable name per line.' },
  { path: 'tools.osSandbox', tab: 'general', section: 'Commands and safety', label: 'Operating-system sandbox', type: 'enum', default: 'off',
    help: 'Linux only: run the agent\'s commands in bubblewrap – the system read-only, only the sandbox copy and /tmp writable.',
    options: [
      { value: 'off', label: 'off', help: 'No OS sandbox.' },
      { value: 'auto', label: 'auto', help: 'bubblewrap when it is installed and works.' },
      { value: 'bwrap', label: 'bwrap', help: 'bubblewrap required: commands fail without it.' },
    ] },
  { path: 'tools.osSandboxNetwork', tab: 'general', section: 'Commands and safety', label: 'Network in the OS sandbox', type: 'boolean', default: false,
    help: 'Commands inside the OS sandbox may use the network.', values: 'On / Off.' },
  { path: 'tools.osSandboxWritable', tab: 'general', section: 'Commands and safety', label: 'Writable in the OS sandbox', type: 'list', default: [],
    help: 'Extra folders commands may write in the OS sandbox, e.g. the Maven or Gradle cache.', values: 'One path per line, e.g. ~/.m2.' },

  // ---------------------------------------------------------------- general: build & tests
  { path: 'verify.timeoutMs', tab: 'general', section: 'Build and tests', label: 'Build/test time limit', type: 'number', default: 900_000, unit: 'min', scale: min, min: 0,
    help: 'Time limit of each build or test command.', values: 'Minutes.' },
  { path: 'verify.fromPipeline', tab: 'general', section: 'Build and tests', label: 'Commands from the CI pipeline', type: 'boolean', default: true,
    help: 'With no build/test command set and no build skill, the commands are taken from the project\'s pipeline file (.gitlab-ci.yml, GitHub workflows, azure-pipelines.yml…), their variables looked up in the code and the build files.',
    values: 'On / Off.' },
  { path: 'verify.fromBuildSystem', tab: 'general', section: 'Build and tests', label: 'Commands from the build system', type: 'boolean', default: true,
    help: 'The last source: when nothing else gives commands, they come from the project\'s build system (CMake, Maven, Gradle, Meson, .NET, Cargo, Go, npm, pytest, Make).',
    values: 'On / Off (Off: no build/test when nothing else gives them).' },
  { path: 'verify.fixFailures', tab: 'general', section: 'Build and tests', label: 'Fix build/test errors', type: 'boolean', default: true,
    help: 'When the build or tests fail because of the work, further rounds fix the errors. A build that does not run here even without the changes is skipped – never "repaired".',
    values: 'On / Off (Off: the failure is only reported).' },
  { path: 'verify.earlyBaseline', tab: 'general', section: 'Build and tests', label: 'Tell the agent when the build cannot run here', type: 'boolean', default: true,
    help: 'When a build the agent runs fails, Kurultay builds the untouched project once beside it. When that fails too – a dependency, a tool or a setting missing here – the agent is told at once and does not spend its steps on repairing the build or its environment.',
    values: 'On / Off (Off: the untouched project is built only when the build after the work fails).' },
  { path: 'verify.pipelineFile', tab: 'general', section: 'Build and tests', label: 'Pipeline file', type: 'text', default: '', example: 'ci/pipeline.yml',
    help: 'The pipeline file when a project keeps it under another name (GitLab: Settings › CI/CD › CI/CD configuration file).',
    values: 'A path in the project. Empty: the usual names are looked for.' },
  { path: 'verify.build', tab: 'general', section: 'Build and tests', label: 'Build command (every project)', type: 'text', default: '', example: 'cmake --build build -j',
    help: 'A build command for every project. Usually left empty: each project\'s kurultay.config.json, a build skill or its CI pipeline gives its own. A command set here comes before all of those.',
    values: 'A shell command run in the project root. Empty: from the project.' },
  { path: 'verify.test', tab: 'general', section: 'Build and tests', label: 'Test command (every project)', type: 'text', default: '', example: 'ctest --test-dir build --output-on-failure',
    help: 'A test command for every project – usually left empty, like the build command.',
    values: 'A shell command. Empty: from the project.' },
  { path: 'verify.lint', tab: 'general', section: 'Build and tests', label: 'Lint command (every project)', type: 'text', default: '', example: 'npm run lint',
    help: 'An optional lint command run with the build and tests.', values: 'A shell command. Empty: none.' },
  { path: 'verify.variables', tab: 'general', section: 'Build and tests', label: 'Pipeline variables', type: 'json', default: {}, example: '{"BUILD_TYPE": "Release", "PLATFORM": "linux64"}',
    help: 'Values for variables the pipeline\'s build/test commands use but do not set (pipeline inputs, CI/CD settings). They win over what the analysis finds in the code.',
    values: 'A JSON object: variable name → value. {} = none.' },

  // ---------------------------------------------------------------- general: index & search
  { path: 'index.maxFileBytes', tab: 'general', section: 'Index and search', label: 'Largest file indexed', type: 'number', default: 524_288, unit: 'KB', scale: 1024, min: 1,
    help: 'Larger files are not indexed (generated code, data).', values: 'Kilobytes.' },
  { path: 'index.repoMapTokens', tab: 'general', section: 'Index and search', label: 'Repo map size', type: 'number', default: 2048, unit: 'tokens', min: 0, step: 256,
    help: 'Size of the map of the most referenced files and symbols the agent starts with.', values: 'Tokens. 0: no repo map.' },
  { path: 'index.summaryLanguage', tab: 'general', section: 'Index and search', label: 'Language of the analysis', type: 'enum', default: 'en',
    help: 'Language of the file summaries, the architecture document and the notes the analysis writes.',
    options: [
      { value: 'en', label: 'English', help: 'English.' },
      { value: 'tr', label: 'Turkish', help: 'Turkish.' },
    ] },
  { path: 'index.include', tab: 'general', section: 'Index and search', label: 'Index only', type: 'list', default: [],
    help: 'Glob patterns of the files to index. Empty: every tracked file except build folders.', values: 'One pattern per line, e.g. src/**.' },
  { path: 'index.exclude', tab: 'general', section: 'Index and search', label: 'Do not index', type: 'list', default: [],
    help: 'Glob patterns of files left out of the index.', values: 'One pattern per line, e.g. **/generated/**.' },
  { path: 'embeddings.mode', tab: 'general', section: 'Index and search', label: 'Semantic search', type: 'enum', default: 'auto',
    help: 'With an embedding model on a server (bge, e5, nomic-embed, Qwen3-Embedding…) search also finds code by meaning, not only by words.',
    options: [
      { value: 'auto', label: 'auto', help: 'Use an embedding model when a server lists one.' },
      { value: 'off', label: 'off', help: 'Word search (BM25) only.' },
    ] },
  { path: 'embeddings.endpoint', tab: 'general', section: 'Index and search', label: 'Embedding server', type: 'text', default: '', example: 'gpu1',
    help: 'The server (endpoint name) of the embedding model.', values: 'An endpoint name. Empty: every server is searched.' },
  { path: 'embeddings.model', tab: 'general', section: 'Index and search', label: 'Embedding model', type: 'text', default: '', example: 'bge-m3',
    help: 'The embedding model that turns code and questions into vectors for the semantic search.', values: 'A model name. Empty: the first one that looks like an embedding model.' },

  // ---------------------------------------------------------------- general: skills, servers
  { path: 'skills.includeUser', tab: 'general', section: 'Skills and tool servers', label: 'Skills of your user folder', type: 'boolean', default: true,
    help: 'Also use the skills in ~/.kurultay/skills, ~/.agents/skills and ~/.claude/skills.', values: 'On / Off.' },
  { path: 'skills.maxPreload', tab: 'general', section: 'Skills and tool servers', label: 'Skills loaded per agent', type: 'number', default: 3, min: 0, step: 1,
    help: 'Most skills given to an agent at the start because they match the task (the agent can open others itself).', values: 'A whole number.' },
  { path: 'skills.paths', tab: 'general', section: 'Skills and tool servers', label: 'More skill folders', type: 'list', default: [],
    help: 'Extra folders or files with skills (SKILL.md).', values: 'One path per line.' },
  { path: 'skills.disabled', tab: 'general', section: 'Skills and tool servers', label: 'Skills not used', type: 'list', default: [],
    help: 'Skills that are never loaded, by name – also when their description matches the task.', values: 'One skill name per line.' },
  { path: 'lsp.servers', tab: 'general', section: 'Skills and tool servers', label: 'Language servers', type: 'json', default: {}, example: '{"clangd": {"command": "clangd", "extensions": [".c", ".cpp", ".h", ".hpp"]}, "jdtls": {"command": "jdtls", "extensions": [".java"], "timeoutMs": 120000}}',
    help: 'Language servers installed on this computer (clangd for C/C++, jdtls for Java…). With one, every edit is checked by it, and the agent gets find_definition, find_references and rename_symbol for the files it serves.',
    values: 'A JSON object: name → {"command", "args", "extensions", "timeoutMs"}. {} = none. clangd with --background-index writes .cache/clangd into the project – add it to .gitignore.' },
  { path: 'mcp.servers', tab: 'general', section: 'Skills and tool servers', label: 'MCP servers', type: 'json', default: {}, example: '{"tracker": {"command": "node", "args": ["tracker-mcp.js"], "readOnlyTools": ["search"]}}',
    help: 'MCP servers (stdio) whose tools the agent may use; they appear as mcp__<server>__<tool>.',
    values: 'A JSON object: name → {"command", "args", "readOnlyTools"}. {} = none.' },
  { path: 'tools.mcpToolBudgetTokens', tab: 'general', section: 'Skills and tool servers', label: 'MCP tool list budget', type: 'number', default: 1500, unit: 'tokens', min: 0, step: 100,
    help: 'When the MCP tools\' descriptions would take more than this per request, the model gets two small tools (mcp_describe, mcp_call) and a list of names instead.',
    values: 'Tokens.' },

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

  // ---------------------------------------------------------------- general: other
  { path: 'stateDir', tab: 'general', section: 'Other', label: 'Project state folder', type: 'text', default: '.kurultay', example: '.kurultay',
    help: 'The folder in every project where Kurultay keeps its index, sessions and sandboxes (never committed – it is added to .git/info/exclude). Changing it leaves the old folder behind.',
    values: 'A folder name relative to the project root.' },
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
  'llm.timeoutMs', 'llm.firstTokenTimeoutMs', 'llm.idleTimeoutMs',
  'jira.intervalMinutes', 'jira.pollSeconds', 'jira.maxWaitMinutes', 'jira.comment', 'jira.transition', 'jira.jql', 'jira.repos',
  'gitlab.followPipeline', 'gitlab.pipelineFixRounds', 'gitlab.pipelineWaitMinutes', 'gitlab.url', 'review.language',
  'orchestrator.maxIterations', 'orchestrator.maxStepsPerWorker', 'orchestrator.subagents', 'orchestrator.testFirst', 'orchestrator.maxMinutes',
  'verify.build', 'verify.test', 'verify.timeoutMs', 'verify.fixFailures', 'verify.earlyBaseline',
  'tools.allowCommands', 'tools.commandTimeoutMs', 'tools.allowNetworkCommands',
  'index.exclude', 'index.summaryLanguage',
  'skills.paths', 'mcp.servers',
  'update.url', 'update.check',
]);
for (const d of SETTINGS_CATALOG) if (!SHOWN.has(d.path)) d.advanced = true;
