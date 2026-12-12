# Kurultay

**A coding agent for air-gapped networks that keeps working when a local LLM stops answering.**

Give it your OpenAI-compatible endpoints and API keys. Kurultay:

1. **Measures every model.** Context window, tool calling, JSON, speed, concurrency capacity, coding and editing accuracy are measured once, and each model gets a score per role.
2. **Indexes the project.** Symbols, the dependency graph, PageRank and a BM25 search index are built without any model. A map-reduce summarisation spread over all models in parallel then writes `ARCHITECTURE.md`, module documents, end-to-end **flow documents** (with source line references and Mermaid diagrams) and `PROJECT_NOTES.md`, which the agent reads on every task.
3. **Does the work.** One agent with **one model at a time** works the whole task through: it explores the code, edits, runs the build and tests itself and keeps the task's requirements as a **todo list**. The build and tests decide when it is done; when they fail, the failures go to a coder in the next round. There is no separate judge or reviewer model.
4. **Keeps going when a model stops answering.** A model that hangs, fails or becomes much slower than usual is quarantined, and the same conversation continues on another model from the step where it stopped.
5. **Takes Jira issues to merge requests.** Issues assigned to you that mention `@kurultay` are done one after another in a work tree of their own, on a branch named after the work (`kurultay/ABC-12-show-threat-id-column`), built and tested, and come back as a merge request with a Conventional Commits title and a comment on the issue.

Use it as a **desktop app** (a portable `.exe` for Windows, an AppImage for Linux – sessions per project, Jira issues, skills and settings with tests, every run as a step-by-step work log; see [Desktop app](#desktop-app)), as an interactive **console**, from the **command line**, or as a **library**.

There are **no npm runtime dependencies**. All it needs is Node.js ≥ 20: no native builds, Python, Docker, CDN or telemetry.

> The name: a *kurultay* is the assembly where decisions were taken together in the Turkic-Mongol tradition. Here, the members of the assembly are your LLMs – one speaks at a time, the others step in when it falls silent.

The console UI, reports and messages are in English; tasks and questions can be written in any language the models understand (Turkish is recognised by the question/task detection).

### Measured

On the bundled bench (Java 8 and C++17 feature tasks, hidden acceptance tests, GLM-5.3-flash as the main model):

| Run (v0.1.0) | Result |
|---|---|
| 6 feature tasks, 20 min each | **6/6 in 24.1 min** |
| The main model stops answering after 3 requests (2 tasks) | **2/2** – finished on the backup model |

Running several models at once (races, council reviews, an acceptance judge from a second model) was tried during development. In the same bench it was slower and less reliable – a second model's judge sent passing work into extra rounds until the time ran out – so it was removed: Kurultay works one way – one agent, one model at a time.

---

## Why?

For an offline company network a coding agent has to do more than edit code: measure an unknown set of local models, index a large C/C++/Java code base so the model finds its way, and – above all – carry on when one of the local servers hangs. Kurultay is built around exactly that.

Kurultay is written from scratch under the MIT licence and contains no code from other projects.

---

## How a task runs

```mermaid
flowchart TB
  T["Task (console, kurultay run, Jira issue)"] --> A
  subgraph A["One agent – one model at a time"]
    direction TB
    C["context: repo map, search hits, project notes, rules, skills"] --> L["agent loop: read · search · edit · run build/tests · todo_write"]
    L --> F["finish (refused once while todo items are open)"]
  end
  A --> V{"build + tests<br/>on the result"}
  V -- failing --> R["next round: one coder gets the failures"] --> A
  V -- green / no commands --> M["3-way merge into the project<br/>(the console asks first)"]
  subgraph FB["When the model stops answering"]
    H["no first token · silent stream · error · much slower than usual"] --> Q["quarantine the model"] --> S["same conversation continues on the next model"]
  end
  A -.-> FB
```

1. **Context.** The agent starts with a repo map (most referenced symbols), the search hits for the task, `PROJECT_NOTES.md`, the project's rules and the skills that match the task. It explores the rest itself.
2. **Todo list.** A task with three or more requirements (list items, sentences) is turned into a checklist the agent keeps with `todo_write` (pending / in_progress / completed / dropped with a reason). `finish` is refused once while items are open; the list survives context compaction.
3. **Checks while it works.** After every edit the file goes through a compiler or LSP check; the agent runs the project's build and test commands itself (`verify` in the configuration) and is told to reproduce bugs with a failing test first.
4. **Done or not.** The agent works in the project folder itself: its edits are in your files as it makes them, and its commands (git, the build, the tests) run there. When it finishes, what it changed is built and tested once. Green (or no commands configured) → done; the desktop shows **Discard** under the turn, the console asks *Keep the changes?* (unless `/auto-apply on`), `kurultay run` asks when `orchestrator.confirmMerge` is true, and `--dry-run` puts the folder back and only keeps `changes.diff`. Red → the failures go back to the agent in the next round, up to `orchestrator.maxIterations`.
5. **Failover.** Every request is watched by three clocks (first token, stream silence, total time) and a hedge timer. A model that misses them is quarantined; the conversation moves to the best other model whose context fits, converted to the text protocol if that model has no native tool calling. The switch is listed in `REPORT.md`.

Several models are still used in parallel where it costs the user no waiting time: the capability probe, the project analysis (`analyze`) and questions (`ask`, answered by a small council).

### Resilience

- **When a model stops answering** (hang, timeout): time to first token (180 s by default + extra time for long prompts), stream silence (90 s) and total time (10 min). A model that times out is not retried for that request; it is **quarantined** (2 min, growing up to 16 min on repeats) and no worker sends it requests.
- **When a model gets slow**: a step that takes 2.5× the model's usual time (at least 30 s) is also sent to the best other coder of similar speed; the first answer wins. After two late answers in a row the agent moves to the other model and the slow one is left out for 5 minutes (`llm.hedge`).
- **The agent fails over permanently**: the failed model is not used again for that task (`llm.stickyFailover`).
- **When the connection drops** requests are retried with exponential backoff. If every model is down, Kurultay waits up to 10 minutes and tries again (circuit breakers are reset).
- **When the server answers `429`/`503` + `Retry-After`** Kurultay waits as long as asked; `requestsPerMinute` spaces requests for rate-limited providers.
- **When the context overflows** the request goes to a model whose window fits. In long runs old tool outputs are cleared first (60% of the window), then the middle of the conversation becomes a structured hand-over note (85%).
- **Loop protection**: the same call with the same result warns on the 3rd time and stops the agent on the 5th. A-B-A-B ping-pong, long read-only exploration and consecutive failing calls are caught too.
- **A model repeating itself** (the same sentence or paragraph over and over, until `max_tokens`): the stream is cut as soon as the loop is clear – the server stops generating – and the model is told so; the third cut reply in a row stops the agent. Only exact repeats over a page of text count; code blocks and tool calls are not looked at. The same long text step after step gets a warning too.
- **Safe editing**: an existing file must be read before it is overwritten or deleted, and re-read after an edit that did not match. Bracket balance and JSON validity are checked after edits. CRLF line endings are preserved; smart quotes and dashes do not break matching; mistyped paths with a single match are corrected.
- **Models that describe tool calls in prose** are handled by a fast model that turns the text into real tool calls (toolshim). Servers without native tool calling, or that reject the `tools` field, are switched to prompt-based tool calling automatically.
- **Nothing is lost, everything can be put back**: before a task first changes a file, what the file was is kept – in a journal while the task runs, in a checkpoint when it ends. Discard (desktop), `/rewind` and `kurultay rewind` put every file back and remove the ones the task made; also after a task that was stopped or cut off. A file you changed since is left alone unless you say otherwise.
- **Your changes are kept**: if you edited a file while the agent was working, the result is merged 3-way. Conflicts get git-style markers and are listed in the report.
- **Truncated answers** (`finish_reason=length`): cut-off JSON or tool calls are requested once more with a larger `max_tokens`; plain text is continued where it stopped.

### Quality and speed

| Feature | What it does | Setting |
|---|---|---|
| **Compiler check after every edit** | C/C++: `-fsyntax-only` with the flags from `compile_commands.json` (headers through a translation unit that includes them). Java: `javac -sourcepath` (`tools.javaRelease: 8` enforces the Java 8 API). **LSP** diagnostics first when configured (clangd, jdtls…). Only real errors in the edited file are fed back | `tools.syntaxCheck`, `lsp` |
| **Test first** | Bugs are reproduced with a failing test first, every change leaves tests behind, existing tests are never weakened | `orchestrator.testFirst` |
| **Definitions in words** | A value the task only describes (a count, a size, what a getter returns) gets its most natural reading, pinned in a test with concrete numbers | – |
| **Work in the project folder** | The agent's edits and commands happen in the folder itself – `git diff`, the build cache and your editor all see them. What a command of the agent changes, makes or deletes counts as the task's change too; one task at a time works in a folder | – |
| **Read-ahead** | Models with a 64K+ window get up to 800 lines per `read_file` (a whole file instead of 100-line pieces), and every read names where the functions and types the code uses are defined elsewhere | `tools.readWindow`, `tools.readAhead` |
| **Few round-trips** | The agent is told to call independent tools in one step; the context lists the files of projects up to 300 files | – |
| **Long tool output to a file** | Output over 8000 characters is saved to a file; the model sees the start, the end, the path and a sha256 and reads the part it needs | `tools.maxToolOutputChars` |
| **Read cache** | Re-reading the same lines of an unchanged file returns a one-line note instead of the content | `tools.readCache` |
| **Context ladder** | 60%: old tool outputs cleared (no model call); 85%: hand-off summary; above 100%: fewer recent turns kept | `llm.microcompactAt`, `llm.compactAt` |
| **Real context windows** | Without a window reported by the server, well-known families get their published window (Kimi, Qwen3: 256K; GLM: 200K; DeepSeek, gpt-oss, Mistral Large, Gemma, Llama: 128K) once the probe's 32K test passed; a context-length error lowers it | `"contextWindow"` per model |
| **Reasoning models** | At least 8K (up to 32K) output tokens; Kimi / DeepSeek / GLM / MiniMax get their `reasoning_content` back with their tool calls; short structured answers (summaries, toolshim) are asked without hidden thinking | `llm.quickStructured`, `"thinking"` per model |
| **Publisher sampling settings** | Known families get their recommended sampling (Qwen3-Coder `0.7 / 0.8 / top_k 20 / 1.05`, Devstral `0.15`, gpt-oss `1.0 / 1.0` …); hybrid Qwen3 gets `/no_think`. Servers that reject `top_k`/`min_p` are asked again without them | `llm.samplingPresets`, `"preset"` per model |
| **Syntax gate** | An edit is compiled against the file before it: errors the file already had are named as not the model's; an edit that adds syntax errors (a missing brace, a stray token) is taken back and the model gets the errors – the broken text never reaches the next steps. Semantic errors (a changed signature whose callers come next) are reported, not refused | `tools.syntaxGate` |
| **Forgiving edits** | `edit_file` also matches text whose spacing inside lines differs, that leaves blank lines out, or that was copied with `read_file`'s line numbers – always only one unambiguous place. A model whose `edit_file` calls keep missing is offered `replace_lines`: line numbers from `read_file` plus the current text of the first line (a stale anchor is refused) | `tools.editFormat: "lines"` |
| **Code navigation** | With a language server (clangd, jdtls…): `find_definition`, `find_references` and `rename_symbol` (all uses in every file at once, or nothing when a file changed meanwhile) | `lsp.servers` |
| **Asks you** | `ask_user`: when the agent (in a task or a plan) needs clarification or wants to validate an assumption it asks 1–4 questions at once, each with 2–4 options (what each means, the recommended one marked, several choices where allowed) or an answer of your own; the work waits for the answers. In the session the questions are a message in the conversation: an option answers its question (several where allowed – Enter sends them), or the box under the conversation answers the question it names (Esc writes to the agent instead). Only in desktop sessions – in the Jira work nobody answers, so the agent makes reasonable assumptions and says what it assumed | – |
| **Explore helper** | `explore` hands a broad question (how does X flow, where is Y configured and used) to a read-only helper with a fresh context; only its answer – facts with `file:line` – comes back, what it read stays out of the agent's context | `orchestrator.subagents` |
| **Edit format per model** | The probe measures `edit_file`, SEARCH/REPLACE and whole-file editing; the agent uses the best one | `tools.editFormat` |
| **Silent context cuts** | A server that cuts the prompt without an error (Ollama's `/v1`, 4K by default) is measured at its real size and you get the fix | – |
| **MCP tools trimmed** | When MCP tool declarations would take more than 1500 tokens per request, the model gets `mcp_describe` and `mcp_call` with a one-line list instead | `tools.mcpToolBudgetTokens` |
| **Learning from outcomes** | Success/failure per role (`~/.kurultay/model-stats.json`) is blended with the probe score | – |
| **Semantic search** | With an embedding model (bge, e5, nomic-embed, Qwen3-Embedding…) search fuses BM25 and cosine similarity with RRF | `embeddings` |
| **Fine-tuning data** | Every verified task saves its conversation (`sessions/<id>/trajectories.jsonl`, OpenAI chat format with tools); `kurultay trajectories` collects them for LoRA training | `orchestrator.saveTrajectories` |
| **Where the time went** | Every `REPORT.md` has a "Time" table and a per-model table of requests / tokens / latency / errors / failovers; `kurultay stats` and `/stats` | – |
| **Evaluation harness** | `kurultay eval <suite>` runs every task in a fresh copy and adds hidden tests afterwards; `--repeat N` gives pass@k and pass^k; `--score <folder>` grades another agent's work with the same tests | – |

---

## Ready-made agents (0.5, in progress)

From 0.5 the work in a session, on a Jira issue and in a review is done by a **ready-made coding agent bundled with Kurultay** instead of Kurultay's own agent: OpenCode (the default), Goose, Cline and one more – the full list, with versions and licenses, is in [THIRD-PARTY-AGENTS.md](THIRD-PARTY-AGENTS.md). The screens, Jira, GitLab, reviews and the model speed check stay as they are.

- **Inside Kurultay, offline.** The agents are the publishers' own released builds, pinned by version and checksum in `agents.lock.json` and shipped in the packages – nothing is installed or downloaded on the user's machine. `node scripts/fetch-agents.mjs [agent] [--platform=linux-x64|win32-x64]` puts them into `vendor/agents/` on a connected machine.
- **Over the Agent Client Protocol.** Kurultay starts the chosen agent as a separate program and talks to it over ACP (JSON-RPC on stdio): sessions, the agent's steps and plan, permission requests, Stop, resuming a session after a restart.
- **Through Kurultay's LLM gateway.** Agents never see the real endpoints or API keys: they talk to a local OpenAI-compatible endpoint on `127.0.0.1` with a key of their own run. The gateway picks the model with Kurultay's router and moves a request to another model when one stops answering.
- **Nothing leaves the machine.** Every agent runs behind a local proxy that refuses all outgoing connections and records what was tried (telemetry, update checks, model catalogs, web tools); the machine's own proxy settings are not passed on. The agents keep their settings, sessions and caches in `~/.kurultay/agents/<agent>/` and write nothing of their own into the project or the user's home.
- **Licenses.** The agents keep their own licenses (MIT and Apache License 2.0); Kurultay does not modify them and ships each license text with the agent (`licenses/agents/`). See [THIRD-PARTY-AGENTS.md](THIRD-PARTY-AGENTS.md).

## Installation (air-gapped)

On a machine with internet access:

```bash
git clone https://github.com/ozknScalebor/kurultay.git
cd kurultay
npm ci            # build tools only (typescript, eslint)
npm test          # ≈430 tests – unit, integration and CLI against mock LLM servers
npm run pack:offline
```

This creates a `release/` folder:

- `kurultay-<version>-cli.tgz`: install on the target with `npm install -g ./kurultay-<version>-cli.tgz`. No internet needed, there are no runtime dependencies.
- `kurultay-<version>-cli-portable-<os>-<arch>/`: for machines **without Node.js**. It contains a Node runtime; run `./kurultay` (`kurultay.cmd` on Windows). Build it on the same OS and architecture as the target.

Prebuilt packages for Linux x64 and Windows x64 are attached to every [GitHub release](https://github.com/ozknScalebor/kurultay/releases) – the command-line packages (`kurultay-cli.tgz`, `kurultay-cli-portable-win32-x64.zip`, `kurultay-cli-portable-linux-x64.tar.gz`) and the desktop app (`Kurultay.exe`, `Kurultay-desktop-x86_64.AppImage`, below); their names carry no version, the release says which one it is. Copy them to the closed network on a USB stick and you are done.

## Desktop app

**Kurultay.exe** (Windows, portable – no setup: copy it anywhere and start it; **Kurultay.json** beside it is its update file) and **Kurultay-desktop-x86_64.AppImage** (Linux) are attached to every release. They carry Kurultay and everything it needs; the target computer needs no internet and no Node.js. The app uses the same `~/.kurultay/config.json`, `settings.json`, capability profile, Jira state and skills as the console, so both can be used side by side.

- **Layout.** One sidebar on the left: Kurultay and **New session** on top, under them the places as icons – *Projects*, *Jira*, *Queue*, *Review*, *Ask*, *Notes*, *Skills* – with **search** and **open a project folder**; the logo leads back to the work list. The work list shows everything Kurultay works on in groups – *In work* (sessions that run, Jira issues that run, wait in the queue or are paused, reviews), *Waiting* (Jira issues not started) and *Done* – each with its project and branch, its Jira issue or merge request (or the lines a session changed), and how long ago it moved; the search narrows it by title, project, branch or issue. A place's own panel takes the list's room (Projects: the projects with their sessions, one click opens one; Jira: the issues; Review; Ask; Skills; Settings). At the bottom: how busy each model is, Settings, and Jira and GitLab with their marks. The sidebar folds to a thin strip (open it again, a new session, a mark while something works) from the button beside New session; a session's or an issue's details on the right fold from the button at the right of its head (both remembered). A project or a session is deleted from the panel (asked first): a session with what its runs kept on disk; a project with its sessions and what Kurultay keeps about it – the project's own files stay, a folder Kurultay made itself goes whole. The look: warm charcoal (or warm paper in the light theme), rounded cards, Inter and JetBrains Mono.
- **Sessions.** Pick the project under the box (or open a folder with the button beside it) and write – a question, a request for a plan, a change. There is no mode to choose: the agent reads from the message what is asked. A question is answered and a plan is written without changing anything ("make a plan for …"); "do it" in the next message makes the change. **A session is one conversation**: every message goes on from the ones before it – the agent has the earlier messages, its own replies and what it did, as in a chat; the conversation is kept with the session and comes back when the app opens again. The project is made ready **once**, not before every message: the first message of a run of the app brings the index and the analysis up to date – git tells whether anything changed since the last analysis (the commit, the changed and new files); nothing changed, nothing is read again – and compares the branch with its remote (again after 30 minutes at the earliest). What the agent changes goes into the index as it works. The conversation stands in a readable column in the middle. A turn shows the agent's steps in plain words in one card, without fixed stages (an edit with the lines it added and removed), folded to its line when the turn is done; a step's detail on a click – the command and its output, the lines read, the diff of an edit. Under the steps the edits of the turn as cards (per file its first changed lines; View diff shows all), then the agent's reply, and while it works a line with what it does now and **Stop**; under the turn the model and the time. **Full log** opens the whole log, with *Follow the end* and *Copy log*. The head shows the session's state (while it works, how long the turn takes) and *···* (the full log, the diff, a new session in the project, delete). The box: **+** puts a skill in the message (`$name`), then the project and its branch, the model (*Auto* names the one it takes now) and send. On the right the **Session** card: how full the agent's context was at its last request, the project, its branch and its analysis, the todo list, the changes with View diff and Discard, the skills used and the full log. Build and tests run after a change unless the agent ran them itself after its last edit; when they fail the same agent is told, in the same conversation, and fixes it. The agent works in your folder itself – its changes are in your files as it makes them. When the work is done (or stopped) the turn shows what changed: **View diff**, and **Discard**, which puts every file back as it was before the task and removes the files the task made; a file you changed since is named first and left alone unless you say otherwise. The agent of the next turn is told that the change is gone. A message written while the agent works reaches it at its next step; **Stop** ends the run. The sessions of each project are listed under it in the sidebar.
- **At a glance.** Every Jira issue and every session in the sidebar has a mark: green – done, orange – running, red – failed, hollow – waiting (to run, for your answer, paused or stopped). Under the models: how busy each one is – the requests in flight from every run of the app out of its parallel capacity, as a bar (green, orange from 60 %, red from 90 %), with who uses it on hover and the issue the Jira work runs on it.
- **Models: the Jira work first.** Jira issues are done one at a time, on the best model of the measured profile. A project session never uses the model the Jira work runs on: *Auto* takes the best free one; **Model** in the composer chooses one for the session (with its usage, speed, first token, tool calls, code edit and context, like the Settings table) – the Jira work's model cannot be chosen while it runs. When the Jira work needs a session's model later, the session moves to another one and says so in its log; a chosen model is tried again from the next task on. With a single model, project sessions wait until the Jira work is done. Two things to know: the first analysis of a Jira repository spreads its file summaries over all models for a while, the session's model too (the Jira work comes first); and the models are kept apart only between the runs of the app – a `kurultay jira` started in a console at the same time does not know about them.
- **Jira Issues.** The issues assigned to you that mention `@kurultay`, with their state (waiting, running, paused, merge request, failed), a refresh button, *Watch every N min* and *Run all waiting*. An issue opens its work log – *Prepare* (fetch, work tree, submodules), *Project*, *Agent*, *Build & tests*, *Deliver* (commit, push, merge request, comment) – next to its description, todo list and details. Every issue names its repository and target branch in its description: `@kurultay{repo:<url>,target_branch:dev}`; what it does not give is shown above the description and is the first line of its log (without `target_branch` the repository's default branch is used; without `repo` the work cannot start).
- **Notes.** A clarification or an extra goal on top of an issue's description: the box under its work log, *+ Add note* on its row in Jira, or the *Notes* page. A running agent reads a new note at its next step; an issue that waits takes its notes when it runs (a new note makes a finished issue wait again). The Notes page lists them all – waiting, in use, done – and deletes them, except one the agent is working on.
- **Ask.** Questions with no project: the model answers from what it knows, nothing is read or changed. They are kept and listed by day (Today, Yesterday, then the date).
- **Skills by step.** A skill's tag says where it is used: *Analysis* (the architecture analysis), *Planning* and *Coding*, *Testing*, *Formatting* (the agent writing the change), *Build* (the build commands and the agent fixing a red build), *Review* (the review, when one runs), *Deliver* (naming the branch, commit and merge request) – or *General*, chosen by keywords as before. A tagged skill is given at its step by itself. *Applies to* puts it in every project, one project or a Jira repository (`tag:` in the frontmatter).
- **Queue.** *Queue* on an issue (or *Queue all waiting*) puts it in a queue – and *Add to queue* on a merge request its review; the issues and reviews in it are done one after another by themselves – when one is done the next one starts, also after the app was closed and opened again. The *Queue* page shows them in order (move up, move down, take off), the one running with its stage, and what the done ones came to (merge request, no change, failed) with a link to the merge request. *Stop* on the running issue pauses the queue; *Go on* continues it.
- **Review.** The open merge requests of your GitLab (every project the token sees; needs *Settings › GitLab*: the address or a repository, and a token with the scope `api`), in groups: *Unreviewed* – nobody commented yet –, *Reviewed* – somebody did (the server's own notes like "added 1 commit" do not count) –, *Changed since review* – new commits after a Kurultay review –, and *Draft – not published*. Two lists and a box on top: the project (each with how many open merge requests it has), then the kind – all, the ones you are reviewer or assignee of, your own – and words of the title, project or author, searched in what the two lists leave. A merge request in the middle shows what was said on it, in order: each discussion with its file and line, its replies, *Resolved*, and which comments are Kurultay's.
  - **Review** lets the models review it: Kurultay fetches the merge request's branch into a work tree of its own (`~/.kurultay/reviews/`), so the reviewer – one agent that cannot change anything – reads the change *in the project*: the code around it, its callers, the headers. It gets the change with the new file's line numbers, what was already said (not to repeat it), and the **review skills** of the change: the languages are taken from the changed files and the standard each is built with from the project's own build files (`CMAKE_CXX_STANDARD`, `-std=`, `maven.compiler.release`, a bundle's `Bundle-RequiredExecutionEnvironment`, …), skills for another language or standard are left out by rule, and of the rest the model picks by name and description. Each finding stands on a line of the change with a severity (blocker, major, minor, nit), the lines around it and – when the fix is short and certain – the corrected code. The model is chosen as for a session: the one the Jira work uses stays with it, a review takes the fastest of the others.
  - **By hand it is a draft**: nothing is sent until you press *Publish* – edit a comment, its severity or its suggested code, take one out, change the summary, or *Discard* all of it. **From the queue** (*Add to queue*) it is reviewed when its turn comes and published at once.
  - **On GitLab** each finding is a comment on its line (the suggestion as GitLab's own block: one click applies it), then one closing comment with the summary, the counts, the languages and the skills. Every comment ends with "— Kurultay". A line the server does not take gets its comment on the merge request with `file:line` in front. Kurultay never approves or merges.
  - **Again after new commits**: *Review the changes* looks only at the files that changed since the reviewed commit and does not say again what it said before.
- **Review, Local.** *GitLab | Local* on top of the Review panel. *Local* reviews a project open in the app, on this computer – nothing goes to GitLab, and it needs no GitLab settings. The panel lists the open projects with their branch and how many files are changed (no filters). A project's review looks at **what is not committed** (the default – new files too) or at **this branch against** another one (its commits and what is not committed). The reviewer reads the project in its folder and cannot change it; nothing of the review is written into the project, and git's staging is left as it is. Its findings stand under the lines of the change, file by file. A finding with a fix has **Apply** (the fix goes into the file while the line still reads as it did at the review; findings below it move with the line count), **Apply all** applies every open fix, and **Discard** puts the files the fixes changed back as they were – a file you changed since is left alone and named. A finding without a fix has **Fix with the agent**: it goes as a message to a session of the project (the same session for the next one). No fix is applied or put back while a session works in the folder.
  - The comments are written in Turkish (*Settings › GitLab › Language of the comments*); code and names stay as they are.
- **Work log.** Every stage heading of the Jira work folds and unfolds (in a Jira issue: *Collapse all* / *Expand all* above the log). The todo list beside it belongs to one agent and names it: `T1` is task 1 of the plan, `T1-1` its first candidate, `T1r-1` a retry on a model not tried yet (the first one made no change), `T1c-2` a further candidate after the first failed the build and tests; a retry starts with a list of its own.
- **Pause, Clean.** *Pause* stops a running issue so that *Resume* goes on from where it stopped. *Clean* (on the issue's screen, asked first) deletes what Kurultay fetched for it on this computer: the issue's work tree, and – when no other issue uses the repository – its clone and its project folder (the repository's skills, rules, index and architecture analysis). Global skills, the branch and the merge request on the server stay; the issue can then be run again from the start (*Run* – the watch does not start it by itself), and an emptied `jira-work` goes too. The question is asked in the app's own dialog; what cannot be deleted because a program keeps a file open is named.
- **When the app opens** it tests Jira, GitLab and the models (quick test) by itself. The models' marks in the sidebar are grey until that test ends, with *Testing the models …* above them for that time; then each mark is green or red, and follows the work from there (a model that stops answering in the middle of a task turns red, with the reason on hover; one that answers again turns green). **While the models are tested no new work starts**: the boxes of a session and of Ask are closed and say so, and the Jira queue and watch, a folder's analysis and a turn queued behind another wait and go on by themselves when the test ends (*Settings › Models › Stop* ends a test early). A quick test lets a model be silent for 30 seconds (an answer must begin within that time and may not pause longer) and asks a silent model twice; a model with a red mark is not the one new work waits for first. The bar under each model shows how much of its measured speed it gives now – the tokens it produces per second over every run of the app, against the speed the profile or the quick test measured (without a measurement: requests in flight of its parallel capacity).
- **The todo list first.** The agent starts a task by writing its todo list (the steps it will take); without one after its first step it is asked once. The list on the right follows each step – one item in progress, each one ticked off as soon as it is done – and every change of it is in the work log too.
- **Nothing to do.** When the work is already there (a paused run that had finished it, someone else did it) or the request does not fit the code, the agent says so (`finish` with status `no_change` and its reason) instead of starting over: no other model is tried, a red build that the work did not cause is not "fixed", and a Jira issue gets the reason as a comment.
- **Updates.** The Windows exe updates itself from a download server, e.g. a Confluence or Jira attachment: *Update file* (Settings › General, `update.url`) is the address of **Kurultay.json**, and **Kurultay.exe** sits next to it. Both are attached to every release – upload the two side by side (the same file names, so the address always serves the latest one). The app reads Kurultay.json when it opens and every 6 hours (`update.check`; *Check now* looks at any time). A newer `version` is downloaded next to the running exe (`Kurultay.exe.download`) and checked against the file's `size` and `sha256`. The running portable exe keeps its own file locked, so the new one takes its place once the app has closed: a bar says the new version is ready – **Restart now** closes the app, a small script waits until the exe is free, puts the new one in place and starts it (when a task runs, it asks first – the task stops and can be continued); **Later** leaves it until you close Kurultay, and the next start opens the new version. A wrong or broken download never replaces anything. The server is asked without a sign-in first; when it wants one (HTTP 401/403, or a sign-in page instead of the file), the token in the `CONFLUENCE_TOKEN` environment variable (or `update.token`) is sent as `Authorization: Bearer` – a Confluence personal access token – and then with the Jira user name (or `update.user`) as user name and token. The folder of the exe has to be writable. Kurultay.json looks like this (`node scripts/update-manifest.mjs Kurultay.exe` writes it):

  ```json
  {"version": "0.3.12", "exe": "Kurultay.exe", "sha256": "<SHA-256 of the exe>", "size": 97508046, "notes": "- what changed", "published": "2026-12-10T09:00:00Z"}
  ```

  `exe` is relative to Kurultay.json's address (or a full URL); the AppImage and the console are not updated this way – the app only says that a new version is there.
- **Never frozen.** Kurultay itself (indexing, reading and writing files, the analysis, git) runs in a process of its own; the window only shows it, so it stays responsive during long steps. `KURULTAY_IN_PROCESS=1` runs it in the window's process as before.
- **Skills.** Global skills (every project) and the skills of one project: write, switch off, load always, keywords, delete, import a folder. Skills a repository carries itself (`.agents/skills`, `.claude/skills`…) are shown read-only. Kurultay ships none.
- **Settings**, each with a test: the model server and the models (*Quick test* – every model once: answers, first token, speed, tool calls, context – and *Full probe*, the capability profile the agent works with), Jira (server, sign-in, the query, comment permission, transition) and GitLab (server, token scope and expiry, repository access, git over HTTPS with git's whole error and its likely cause, target branch, submodules) – the repository and target branch on the GitLab tab are for this test only, the Jira work takes them from each issue, the token is used for the work too; Jira and GitLab have a mark each in the sidebar (Jira's follows its last test or, when newer, the last read of the issues); every setting of `settings.json` – on the tab it belongs to (model requests on Models, Jira timings on Jira, the pipeline on GitLab, everything else on General with a search box), each with an ⓘ that says what it does, which values it takes, its default and where it is kept; a dark and a light theme.

Build it yourself: `npm run build`, then in `desktop/`: `npm ci` and `npm run dist` (`node scripts/build.mjs --dir` for an unpacked folder). `npm test` in `desktop/` drives every screen and button of the real window against mock models and a fake Jira/GitLab (on Linux without a display: `xvfb-run -a npm test`).

## Quick start

### Interactive console (recommended)

```bash
kurultay            # or: kurultay console --workspace /my/project
```

```
 ╦╔═╦ ╦╦═╗╦ ╦╦ ╔╦╗╔═╗╦ ╦
 ╠╩╗║ ║╠╦╝║ ║║  ║ ╠═╣╚╦╝
 ╩ ╩╚═╝╩╚═╚═╝╩═╝╩ ╩ ╩ ╩
 v0.1.1 · one agent, every local LLM as its backup · offline

LLM settings  1 endpoint (1 reachable) · 4 models · 14 parallel slots · capability profile: saved
  Endpoint
  main            http://10.0.0.11:8000/v1    4 models   ● 18 ms
  Models
  name                        context  tools   tok/s  parallel  best roles         state
  gpt-oss-120b@main           128K     native  61     8         planner, judge     ready
  devstral-small-2@main        256K     native  95     4         coder, reviewer    ready
  ...
  timeouts: first token 3 min · silence 90 s · total 10 min · pause after a hang 2 min

No project open. /workspace <path> opens one, /workspace 1 the first recent one:
  1) ~/projects/uart-driver   current folder
  2) ~/projects/gateway       last used 2026-10-21
kurultay ❯ /workspace 1
  ✓ index: 412 files, 3,180 definitions, 1,204 dependencies
  ✓ architecture analysis up to date
uart-driver ❯ Add DMA support to the UART driver
→ task: one agent works it through (/ask to only ask)

Kurultay – 4 models · session 2026-10-23T09-12-40
Planning…

Plan – 1 subtask
  1. Add DMA support to the UART driver

▸ T1  Add DMA support to the UART driver  [devstral-small-2@main]
    ✓ T1-1 done – 14 steps, 3 files (devstral-small-2@main)
...
Verification: passed
3 files, +120/-4 lines. Keep the changes? [y/N] y
Changed in the project: 3 files written
```

- **On start** it shows the live state of the endpoints, the models, their measured capabilities, parallel capacity and timeout settings. Without any configuration it asks once for the endpoint URL, the API key and the model names, and writes them to `~/.kurultay/config.json` (see [Configuration](#configuration)).
- **Jira & GitLab** (when the configuration has a `jira` section): the start screen also shows whether Jira answers, which user the token belongs to, how many issues wait for `@kurultay`, the GitLab version, the branch that will be used and whether the start-up watch is on. `/jira` lists the waiting issues, `/jira run [KEY]` does them, `/jira startup` and `/jira log` – all without a workspace, since the Jira work happens in its own clone.
- **The prompt takes commands at once.** A project is opened with `/workspace <path>` (or `kurultay --workspace <path>`); `/workspace` alone lists the recent ones, `/workspace 2` opens the second. Commands that need a project say so; `/jira` needs none. When a project opens, the index is updated and changed files trigger an incremental architecture analysis (skip with Ctrl+C; `/index`, `/analyze` do it by hand).
- **The capability probe runs once, on start.** Models without a measured profile are probed right after the start screen (also before the first Jira issue), and the result is saved in `~/.kurultay/capabilities.json` for every project; later starts do not probe again. Only a model added to the configuration later is probed (on its own). `/probe` re-measures every model, `/probe <model>` one of them, `/probe --deep` measures more (bigger context, more parallel requests).
- **Typing `/` opens the command menu**; it filters as you type, ↑/↓ selects, Tab/Enter runs. Command arguments (`/intent a` → `ask`), `@file` and `$skill` complete too.
- **Plain text**: a question (`where is …?`, `how does … work`, `explain …`; Turkish questions are recognised too) is answered by the models as a council and follow-up questions know the previous answers; a task goes to the agent, and you are asked before the result is applied to the project. `/ask`, `/run` or `/intent` pin the behaviour. `!command` runs a shell command.
- A running job stops with **Ctrl+C** (half-done changes are rolled back). Whatever you typed meanwhile goes to the next prompt.
- **UI**: answers and reports are rendered as Markdown (headings, lists, tables, highlighted code blocks). Below the prompt is a status line: git branch, mode, ready models, **tokens spent in this session and the context fill of the last answer**, session.
- **Token and context tracking**: during long jobs the spinner shows elapsed time, LLM requests in flight, input/output tokens spent on this job and **the fullest context right now** (e.g. `context 62% (80K/128K)`). When the job ends a one-line summary is printed (`⟡ 18 requests · 16K in / 829 out tokens · peak context 11% (1.8K/16K) (model)`). `/stats` (or `/context`, `/tokens`) shows the session totals, the last answer's context as a bar, and a per-model table of requests / tokens / mean latency / **peak context fill** / errors; `/stats reset` clears the counters.
- **Plan mode** (`/plan on`): a planner writes a plan first and shows it before any code is written; Enter or `y` approves, `n` cancels, anything else you type makes the planner revise it with your feedback.
- **Budget and resume**: when `orchestrator.maxTokens` / `maxMinutes` runs out, the job stops without touching the project. An interrupted task (budget, Ctrl+C, crash) continues from the subtask where it stopped with `/continue-run`; finished subtasks are not run again.
- **Output** is grouped by phase. Each phase starts with a heading line (`── Planning ────`, `── Coding`, `── Checks`, `── Summary`) and one dim line saying what happens in it. A rule separates the output from the prompt. Retried requests (a dropped connection, a timeout that is retried) show as a dim `↻ … retrying` line instead of a warning. Tool calls, shell commands and single LLM requests only appear with `/verbose on`.
- **Live activity**: while a job runs, the rows under the spinner say what is happening now and which model does what:
  ```
  ⠧ Task · 2m 13s · 1 LLM request running · 120K↑ 8K↓ tokens · Ctrl+C to cancel
    now: T1: the agent is coding
    T1-1  devstral-small-2     editing CsvProductLoader.java · step 7
  ```
- **Windows window that closes at once**: on some company PCs Node always runs in a window of its own, which closes – with Kurultay's answer or error – as soon as the command ends. `kurultay --pause …` (or `setx KURULTAY_PAUSE 1` once) waits for Enter before the window closes; unexpected errors also go to `~/.kurultay/last-error.log`.
- **Old Windows consoles** (cmd.exe / PowerShell in conhost) cannot draw some symbols; Kurultay detects them and prints plain ASCII instead (`+` for ✓, `>` for →, …). Windows Terminal, VS Code and Git Bash get the Unicode version. Force it with `--ascii` or `KURULTAY_ASCII=1` (`=0` forces Unicode).
- Main commands: `/models`, `/model add|remove`, `/llm` (timeouts, `/llm set …`), `/endpoint add|remove`, `/probe`, `/workspace`, `/index`, `/analyze`, `/ask`, `/run`, `/plan`, `/continue-run`, `/stats`, `/mcp`, `/intent`, `/skills`, `/search`, `/map`, `/status`, `/runs`, `/report`, `/diff`, `/dry-run`, `/auto-apply`, `/verbose`, `/ui`, `/clear`, `/exit`.

#### Sessions

| Command | What it does |
|---|---|
| (automatic) | Every question and task turn is saved (`conversations/` in the project's folder under `~/.kurultay/projects/`) |
| `/sessions` | Saved sessions (with branches and where they came from) |
| `/resume [n]`, `kurultay --continue`, `kurultay --resume <id>` | Continue a session: question history, mode, skills and other settings come back, with a recap of the last turns |
| `/history` | Turns of this session; those that changed the project are marked |
| `/rewind [turn]` | Go back to before that turn: changes that this and later tasks applied to the project are undone and the turns are removed from the conversation. Files edited by hand since then get a warning and a confirmation. From the command line: `kurultay rewind [session]` |
| `/branch [title]` | Branch the conversation here; the previous branch comes back with `/resume` |
| `/worktree new <name>` | Opens a git worktree of the project (kept under `~/.kurultay/projects/<project>/worktrees/<name>`) on branch `kurultay/<name>` and switches to it. Index, analysis and capability profile are copied, not recomputed. Also `kurultay --worktree <name>` |
| `/worktree diff · merge · commit · exit · remove · list` | See the diff, merge into the main branch (with confirmation, rolled back on conflicts), return to the main repository, delete |

What every changed file was before the task is written to the session folder (`checkpoint.json`); rewinding – and the desktop's Discard – use that checkpoint. **Nothing of Kurultay is written into your project**: its index, analysis, sessions and the project's skills and rules are kept in `~/.kurultay/projects/<project>` (the folder's name and a mark of its path), so there is nothing to add to `.gitignore`. A `.kurultay` folder a version up to 0.3.17 left in a project is moved there the first time the project is used, and removed from the project.

LLM settings and capability profiles are kept per user (`~/.kurultay/`; change with `KURULTAY_HOME`), so projects do not need to be re-measured. A project's `kurultay.config.json` is used when present; **if it has no endpoints** it extends the user configuration (the project only carries its build/test commands and rules).

### Command line

```bash
cd /my/project
kurultay init        # kurultay.config.json; templates for rules, skills, review_rules.md in ~/.kurultay/projects/<project>
# edit baseUrl, apiKey and the model names in kurultay.config.json
kurultay probe       # once: capability profile → ~/.kurultay/capabilities.json
kurultay analyze     # index + summaries with all models → ARCHITECTURE.md in ~/.kurultay/projects/<project>
kurultay run "Add DMA support to the UART driver; existing tests must pass" --ui
```

No GPU yet, or want to try it first? Use the mock LLM server: `kurultay mock --port 9100` and give `http://127.0.0.1:9100/v1` as the endpoint.

## Commands

| Command | Description |
|---|---|
| `kurultay` / `kurultay console` | Interactive console (`--workspace <dir>`, `--no-probe`, `--no-analyze`, `--ascii`) |
| `kurultay rewind [session]` | Undo the changes a task applied to the project (default: last task; `--yes`, `--force` for files changed since) |
| `kurultay init` | Creates configuration and rule templates; guesses build/test commands (CMake, Meson, Maven, Gradle, Cargo, Go, npm, pytest, Make) |
| `kurultay probe [--model a,b] [--deep] [--quick]` | Measures the models again and saves the profile (all configured models, or only `--model`). Standard: 2 coding + 2 editing tasks, context up to 32K, 1→2→4 parallel requests. `--deep` measures up to a 256K context and 16 concurrent requests; `--quick` skips the coding benchmark; `--minimal` sends about 4 requests per model (reachability, speed, tool calling, JSON) and takes the window from the server or the model family |
| `kurultay index [--embed]` | Static index (no LLM needed); `--embed` also builds the semantic search vectors |
| `kurultay analyze [--force] [--drafts N] [--flows N]` | Parallel summaries, architecture document, `PROJECT_NOTES.md` and documents for the N most important flows (`--flows 0` turns them off). Incremental: only changed files are summarised again |
| `kurultay skills` | Lists the skills found and validates them against the specification. `skills new <name> --description "..."` creates a skill folder |
| `kurultay run "<task>"` | `--req requirements.md`, `--skill a,b`, `--dry-run`, `--yes`, `--ui`, `--approve-plan`, `--max-tokens N`, `--max-minutes N` |
| `kurultay run --resume [session]` | Continues an interrupted / out-of-budget task from the subtask where it stopped |
| `kurultay eval <suite>` | Quality measurement with hidden tests: `--tasks a,b`, `--repeat N`, `--out <dir>`, `--keep`, `--validate` |
| `kurultay stats [--runs N]` | Per-model requests/tokens/time of the last tasks and the learned success rates |
| `kurultay trajectories [--out file]` | Collects the conversations of verified tasks into one JSONL file for fine-tuning |
| `kurultay ask "<question>"` | A question about the project; the models answer separately, a chair model merges |
| `kurultay map [--tokens N] [--focus a,b]` | Repo map (most referenced files and symbols, ranked by PageRank) |
| `kurultay search "<query>"` | Code search (BM25; BM25 + embeddings with RRF once vectors exist) |
| `kurultay status` | Models, index and recent sessions |

`--ui` opens a **live dashboard** at `http://127.0.0.1:7420` that loads nothing from outside; it shows the load of every model and the steps of every worker side by side.

## Configuration

### Where the settings live

| File | Used for |
|---|---|
| `~/.kurultay/settings.json` | Every setting with its default – timeouts, Jira timings, limits, the agent, editing, commands, build and tests, index, skills, language servers – written on the first start and completed with the settings a newer version adds (the values in it are never changed), so they can be found and changed; the desktop app's Settings screen edits it and explains each one. An empty text means "not set", `auto` and `0` mean "Kurultay decides" where the setting says so. `/llm set …` writes here. Lowest priority: the files below win |
| `~/.kurultay/config.json` | What has to be entered: the models and keys, Jira and GitLab access – for every project. The console writes it on the first start (it asks for the endpoint URL, the API key and the model names), or copy [`config_template.json`](config_template.json) there and fill it in. `KURULTAY_HOME` moves the folder |
| `<project>/kurultay.config.json` (or `config.json` in the project's folder under `~/.kurultay/projects/`) | Project settings: build/test commands, rules, tool options. **Without endpoints it extends the user file** – the project only carries what is its own. With endpoints it replaces the user file |
| `--config <file>` | An explicit file (CI, the bench); the project's own file is still merged on top of it |
| `~/.kurultay/` (the rest) | One layout for the desktop app, the console and the command line: `console.json` (recent projects), `sessions/` (the app's sessions), `jira-state.json` (the issues, and whether Jira is watched), `jira.log`, `jira-logs/` (each issue's work log), `jira-progress/`, `jira-work/` (the clones and work trees), `projects/` (each repository's skills, rules and analysis), `checks.json` (the last connection tests). Files of versions up to 0.2.4 in `~/.kurultay/desktop/` are moved there once |

The files are plain JSON (the `//` comments below are explanations only – leave them out). Any string can use environment variables: `"${JIRA_TOKEN}"` or `"${KURULTAY_API_KEY:-none}"` with a default, so keys and passwords need not be written into the file. `kurultay init` writes a project file with the build/test commands it guesses (CMake, Meson, Maven, Gradle, Cargo, Go, npm, pytest, Make).

### Starting from the template

[`config_template.json`](config_template.json) lies in the Kurultay folder (next to `kurultay.cmd` in the portable package). Copy it as your user configuration:

```bat
mkdir %USERPROFILE%\.kurultay
copy C:\kurultay\config_template.json %USERPROFILE%\.kurultay\config.json
```

(Linux: `cp config_template.json ~/.kurultay/config.json`.) It has only what you have to enter – the LLM server, the models, an optional helper model, Jira and GitLab access – with a `$comment` in every section; everything else has a default and is in `settings.json`, which Kurultay writes next to it on the first start. Every value you have to enter is written as `<...>` – e.g. `"baseUrl": "<address of your LLM server, ending in /v1 – e.g. http://10.0.0.5:8000/v1>"`. Replace them and delete the sections you do not use. Until then Kurultay does not start but names what is left:

```
~/.kurultay/config.json still has values to fill in: baseUrl, apiKey, models[0], jira.url, jira.token – replace each <...> with your value, or delete a section you do not use (jira, gitlab, helper).
```

### The smallest configuration

One server, one key, a list of model names:

```jsonc
{
  "baseUrl": "http://10.0.0.11:8000/v1",
  "apiKey": "${KURULTAY_API_KEY}",
  "models": [
    "devstral-small-2",                              // the first is not special – see primaryModel
    "gpt-oss-120b",
    { "id": "glm-4.5-air", "apiKey": "another-key" }    // a model with its own key
  ],
  "orchestrator": { "primaryModel": "devstral-small-2" },   // the agent's model; the others are its backup
  "verify": { "build": "cmake --build build -j", "test": "ctest --test-dir build" }
}
```

- **`primaryModel`** picks the model the agent works with. Without it the model with the best coder score from the probe is used. The other models only take over when it stops answering (and do the analysis and `ask` in parallel).
- **`verify`** matters most: the build and tests are what decide whether a task is done. Without them the result is applied unchecked and you get a warning.
- In the console `/model add <name> [apiKey]`, `/model remove <name>`, `/endpoint add|remove` and `/llm set …` edit the user file. Examples: [`examples/kurultay.config.simple.json`](examples/kurultay.config.simple.json), [`examples/kurultay.config.full.json`](examples/kurultay.config.full.json).

### Several servers and a helper model

```jsonc
{
  "endpoints": [
    { "name": "gpu1", "baseUrl": "http://10.0.0.11:8000/v1", "apiKey": "${GPU1_API_KEY}" },
    { "name": "gpu2", "baseUrl": "http://10.0.0.12:8000/v1", "apiKey": "${GPU2_API_KEY}", "models": ["gpt-oss-120b"] }
  ],
  "helper": {                                          // a small model, e.g. llama.cpp on this PC
    "baseUrl": "http://127.0.0.1:8080/v1",             // apiKey defaults to "none"
    "models": ["gemma-3-1b-it"],
    "roles": ["fast", "summarizer"]                    // the default
  },
  "models": { "devstral-small-2@gpu1": { "primary": true } }
}
```

A model is addressed as `name@endpoint` (or just `name` when it is unique). An endpoint without `models` lists its models with `GET /models`; embedding and reranker models are left out of the coding work automatically. Helper models only do their roles – `summarizer` (summaries during the analysis) and `fast` (context compaction, turning a prose reply into a tool call); they never write code unless no other model is reachable.

### Reference

Every field is optional unless marked *required*; the defaults are what Kurultay uses without the field. Any field can go into any of the files above; by habit the access fields (endpoints, `jira.url`/`token`, `gitlab.*`) live in `config.json` and the rest in `settings.json`.

#### Endpoints (`endpoints[]`, or the top-level `baseUrl` / `apiKey` / `models`)

| Field | Default | Meaning |
|---|---|---|
| `name` | `main` | Short unique name, the part after `@` in model keys |
| `baseUrl` | *required* | OpenAI-compatible base URL, e.g. `http://10.0.0.11:8000/v1` (vLLM, llama.cpp, Ollama, LM Studio, TGI, LiteLLM, SGLang) |
| `apiKey` | – | Sent as `Authorization: Bearer …`; local servers often accept any value |
| `models` | discovered | Model ids to use; strings or `{ "id": …, "apiKey": … }` |
| `maxConcurrency` | probe decides | Most requests at the same time for this server (shared by its models). Set it only when the server or the provider plan needs a cap |
| `requestsPerMinute` | no limit | Requests are spaced to stay under a provider limit (NVIDIA NIM free tier: 40); servers with the same URL and key share it |
| `timeoutMs`, `firstTokenTimeoutMs`, `idleTimeoutMs` | from `llm` | Watchdog times for this server |
| `headers` | – | Extra HTTP headers |
| `roles`, `rolesOnly` | – | Default roles for its models; `rolesOnly: true` limits them to those roles (what `helper` sets) |
| `disabled` | `false` | Keep the entry but do not use it |

#### Models (`models` – a map keyed by `name@endpoint` or `name`)

| Field | Default | Meaning |
|---|---|---|
| `primary` | `false` | The agent's model (same as `orchestrator.primaryModel`) |
| `apiKey` | the endpoint's | Key for this model only |
| `contextWindow` | probe / server / model family | Context size in tokens (when the server reports none and the family is unknown) |
| `maxOutputTokens` | model dependent | Upper limit for one answer |
| `nativeTools` | probe | Force native tool calling on or off (off = `<tool_call>` text protocol) |
| `roles` | probe scores | Pin roles: `planner`, `coder`, `summarizer`, `reviewer`, `judge` (plan merge, architecture drafts), `fast` |
| `rolesOnly` | `false` | Use the model only for its `roles` |
| `temperature` | publisher preset or 0.2 | Sampling temperature for agent steps |
| `preset` | `true` | `false` = do not apply the publisher's recommended sampling |
| `thinking` | model dependent | Hybrid reasoning models (Qwen3): `true` keeps hidden reasoning on; otherwise `/no_think` is added |
| `extraBody` | – | Fields merged into every request body, e.g. `{"top_k": 20}` |
| `timeoutMs`, `firstTokenTimeoutMs`, `idleTimeoutMs` | from the endpoint / `llm` | Watchdog times for this model |
| `disabled` | `false` | Leave the model out |

#### `llm` – requests, watchdogs, failover

| Field | Default | Meaning |
|---|---|---|
| `firstTokenTimeoutMs` | `180000` | No first token (text, reasoning or tool call) within this time → the model counts as not answering (0 = off) |
| `prefillMsPerToken` | `2` | Extra first-token time per prompt token (long prompts need prefill time) |
| `idleTimeoutMs` | `90000` | The stream is cut after this much silence (0 = off) |
| `timeoutMs` | `600000` | Upper limit for one request |
| `timeoutRetries` | `0` | Further tries on the same model after a timeout before failing over |
| `timeoutCooldownMs` | `120000` | Quarantine of a model that timed out (doubles on repeats, at most ×8; 0 = off) |
| `stickyFailover` | `true` | The agent never goes back to a model that failed during the task |
| `hedge` | `true` | A step that takes 2.5× the model's usual time is also sent to a similar-speed model; the first answer wins, two late answers move the agent to the other model |
| `hedgeMinMs` | `30000` | Never hedge before this (2 min before the first measured step) |
| `samplingPresets` | `true` | Publisher sampling settings for known model families |
| `quickStructured` | `true` | Short structured answers (summaries, plans, localisation) are asked without hidden thinking |
| `microcompactAt` | `0.6` | Share of the usable window at which old tool outputs are cleared |
| `compactAt` | `0.85` | Share at which the middle of the conversation becomes a hand-off summary |

#### `verify` – what decides that a task is done

| Field | Default | Meaning |
|---|---|---|
| `build` | – | Build command, e.g. `cmake --build build -j`, `mvn -q -DskipTests package` |
| `test` | – | Test command, e.g. `ctest --test-dir build --output-on-failure`, `mvn -q test` |
| `lint` | – | Optional lint command |
| `timeoutMs` | `900000` | Time limit of each command |
| `fromPipeline` | `true` | With neither `build` nor `test` set, take them from the project's CI pipeline (see below) |
| `pipelineFile` | – | The pipeline file, when the project keeps it under another name (GitLab: Settings → CI/CD → CI/CD configuration file), e.g. `"ci/pipeline.yml"` |
| `fixFailures` | `true` | Fix the build/test errors the work causes in further rounds (a build that cannot run here at all is skipped, never "fixed") |
| `earlyBaseline` | `true` | When a build the agent runs fails, build the untouched project beside it; when that fails too, the agent is told at once not to repair the build |
| `variables` | – | Values for variables the pipeline's build/test commands use but do not set (pipeline inputs, CI/CD settings), e.g. `{ "BUILD_TYPE": "Release" }`; they win over what the analysis finds in the code |

The commands run in the project folder. The agent is told to run them before it finishes; Kurultay runs them on what the agent changed when it is done.

**From a skill.** A skill may give the commands in its front matter – `build: cmake -S . -B out && cmake --build out` and `test: ctest --test-dir out` (see [Skills](#skills-agent-skills-compatible)). With nothing configured they come first (the project's skills before the global ones); the pipeline is still examined, its open variables looked for, and when the skill's build fails its commands are tried – the ones that build are used from then on, and the log says so. Skills are looked at again before every build: a build skill written while a task or a Jira issue runs counts from its next build.

**The order at the build step:** the configuration's commands → a build skill → the CI pipeline's commands, with their variables found in the code, then in the project's build files → the project's build system itself (`verify.fromBuildSystem`, default on): CMake (`CMakePresets.json`: the configure preset for this OS with its build and test presets; else `cmake -S . -B build` + `ctest` when the project has tests), Maven (`mvn -B -q -DskipTests package`, `mvn -B -q test` when there is `src/test`; `mvnw` when it has one), Gradle (`assemble`, `test`), Meson, .NET (`dotnet build/test -c Release`), Cargo, Go, npm scripts, pytest, Make (`make`, `make test`/`check`). Commands that do not build the project here – also without any change – make the step skipped, not "repaired". Nothing found at all: the build is skipped – and the agent does not build on its own either.

**From the CI pipeline.** When neither `build` nor `test` is configured (and no skill gives them – otherwise as the fallback), Kurultay reads the project's pipeline file – `.gitlab-ci.yml`, `.github/workflows/*.yml` (also `.gitea/`, `.forgejo/`), `azure-pipelines.yml`, `bitbucket-pipelines.yml`, `.drone.yml`, `.woodpecker.yml`, and YAML files in `.gitlab/`, `.gitlab/ci/`, `ci/`, `.ci/` (or the file `pipelineFile` names) – because it already says how the project is built and tested. GitLab `include:` files of the same repository are read too (`include: ci/build.yml`, `- local: …`, patterns like `ci/*.yml`, nested up to three levels); includes from other projects, templates or URLs cannot be read offline and are skipped. From its jobs and steps it takes the commands of build and test tools (Maven, Gradle, Ant, Make, CMake/CTest, Ninja, Meson, npm/yarn/pnpm, dotnet, MSBuild, Go, Cargo, pytest/tox, Bazel …):

- the pipeline's `variables` / `env` are filled in (`$MAVEN_CLI_OPTS`), the checkout folder (`$CI_PROJECT_DIR`, `$GITHUB_WORKSPACE`) becomes the project root, a `cd` before a command and `working-directory` are kept; Azure `Maven@3` / `Gradle@2` tasks become `mvn …` / `gradlew …`;
- left out: deploy, release, publish, pages, container, security-scan, lint and docs jobs; commands that push, upload, log in, use docker/kubectl/ssh/curl, or install packages (`npm ci`, `pip install`, `apt-get` – the offline PC has what it needs, or the command fails visibly); a command with a variable that has no value (see below);
- a command that tests (`mvn test`/`verify`, `ctest`, `npm test`, `go test`, `make check` …) or runs in a test job is the test command, the others the build command (up to three each, joined with `&&`).

**The build files.** A variable the code does not set is looked for in the build files, by where it goes in the command:

| In the command | Read from | Taken without asking |
|---|---|---|
| Maven `-P$X`, `-Dp=$X` | `pom.xml` (root and modules): profiles, properties | the profile activated for this OS (`<activation><os>`), or named for it; the pom's `<p>` |
| Gradle `-Pp=$X` | `gradle.properties` | its value |
| CMake `--preset $X` (configure, `--build`, `ctest`) | `CMakePresets.json`, `CMakeUserPresets.json` (not hidden) | the preset for this host (`condition: hostSystemName`), or named for it, or the release one |
| CMake `-DNAME=$X` | `CMakeLists.txt` / `*.cmake` (`option`, `set(… CACHE)` with its `STRINGS`), the presets' cache variables | the default |
| `-DCMAKE_BUILD_TYPE=$X`, `--config $X`, `ctest -C $X`, Meson `--buildtype` | the project's own build type | it, else Release |
| `make $X`, `ninja $X` | the targets of the Makefile / `build.ninja` | `all`, `build`, else the first target |
| Meson `-Dopt=$X` | `meson_options.txt` / `meson.options` (choices, value) | the default |
| .NET / MSBuild `-c $X`, `/p:Configuration=$X`, `/p:Platform=$X`, `/p:Prop=$X` | `*.sln` configurations and platforms, `*.csproj` / `*.props` | Release; Any CPU / x64; the property's value |
| `npm run $X`, `yarn $X` | the scripts of `package.json` | `build` |
| Cargo `--profile $X`, `--features $X` | `Cargo.toml` | release; default |
| `tox -e $X` | the envlist of `tox.ini` | the first env |

When several fit, a model chooses – only among the values the project offers. When the build then fails, a model reads the error with the values and what the build files offer once, and the build is tried once more if it names other values.

**Errors are fixed, the build command is not.** When the build or tests fail after the work, the build is tried once without the changes. Does the project not build here even then (or fail the same way) – the command, a dependency, a setting, the network – the build/test step is skipped and the log says why: nothing tries to "repair" the build command or the environment. When it builds without the changes, the errors are the work's, and further rounds fix them (`verify.fixFailures: false` turns those rounds off). The agent does not have to find this out itself: as soon as a build it runs fails, the untouched project is built beside it, and when that fails too the agent hears it at its next step – it stops working on the build and checks its change by reading (`verify.earlyBaseline`). The agent's own commands may not reach servers (`curl`, `wget`, `Invoke-WebRequest`, `ssh`… – `tools.allowNetworkCommands`); the build tools may. A stopped command ends with everything it started (a Maven JVM, a compiler).

**Variables from outside the pipeline.** Build commands often use values the pipeline gets from outside – pipeline inputs (`spec: inputs` / `$[[ inputs.x ]]`), the project's CI/CD variables. `${X:-default}` takes its default and the values every CI run has get a local one (`$CI_PIPELINE_ID` → `0`, `$CI_COMMIT_SHORT_SHA` → `local`). For the rest the analysis looks in the code: Makefiles (`X ?= …`), CMake (`set(X …)`, `option(X … ON)`), shell scripts and `.env` files, `.properties`, Dockerfiles (`ARG X=…`), Maven properties, other YAML/JSON files and `${X:-…}` expressions. When the code gives several values, a model reads the places that mention the variable and names the one to use – only a value written in the code is taken. The values are kept in `pipeline-vars.json` of the state folder (for Jira: the project folder) and shown in the log; a variable with no value is reported with how to set it (`verify.variables`), and the commands that need it are left out until then.

The console shows what it took when the workspace opens (`build/test from .gitlab-ci.yml: …`), and so does every Jira issue. `kurultay init` writes the same commands into the project file, where you can change them. Configured commands always win; `"fromPipeline": false` turns it off.

#### `orchestrator`

| Field | Default | Meaning |
|---|---|---|
| `primaryModel` | best coder | Model id or key of the agent's model |
| `maxIterations` | `4` | Most rounds per task, the first included; a round after the first gets the build/test failures |
| `maxStepsPerWorker` | `0` | Tool-call steps of one agent run; 0: no limit – the agent hears every 25 steps how long it has worked and where its steps went, at 80 % of `maxMinutes` that it should finish, and a stuck agent is stopped by the loop checks |
| `maxConsecutiveErrors` | `6` | Stop an agent after this many failing tool calls in a row |
| `subagents`, `subagentSteps` | `true`, `15` | The `explore` tool (a read-only helper with a fresh context, at most 8 per agent) and its step limit |
| `testFirst` | `true` | Reproduce bugs with a failing test first, leave tests behind |
| `confirmMerge` | `false` | `kurultay run` asks *Keep the changes?* when the work is done – "no" puts the folder back (the console always asks unless `/auto-apply on`) |
| `approvePlan` | `false` | Show a plan and wait for approval or feedback before any code is written (`--approve-plan`, `/plan on`) |
| `maxTokens`, `maxMinutes` | `0` (no limit) | Budget of a run; when it runs out the run stops and can be continued with `run --resume` / `/continue-run` |
| `saveTrajectories` | `true` | Keep the conversation of verified tasks as fine-tuning data |
| `localize` | `true` | Narrow the code down to files and functions before the agent starts (projects with 8+ files) |
| `speedBand` | `3` | A model this many times slower than the best one is the last one tried (0 = speed does not decide) |

#### `tools` – what the agent may do

| Field | Default | Meaning |
|---|---|---|
| `allowCommands` | `true` | `false` disables shell commands entirely |
| `commandTimeoutMs` | `600000` | Time limit of one command |
| `commandPolicy` | `deny` | `deny`: refuse `denyPatterns`; `allow`: every `&&`/`|`/`;` segment must match the allow-list (`allowPatterns` extends it) |
| `denyPatterns` | `rm -rf /`, `mkfs`, `dd if=`, fork bomb, `shutdown`, `reboot`, `git push` (with options before it too), `curl … \| sh` | Regexes of refused commands. Before them, a recursive delete of the system root, the home folder or what lies above the project – in any spelling (`rm -fr /`, `rm -r -f ~`, `rd /s /q C:\`, `del /s /q C:\*`, `Remove-Item -Recurse $env:USERPROFILE`) – and formatting a drive are always refused |
| `scrubEnv`, `envPassthrough` | `true`, – | Variables whose name has a secret word as one of its parts or at its end (`API_KEY`, `DB_PASS`, `GITHUB_TOKEN`, `APIKEY`, `MYSQL_PWD`, `SSH_AUTH_SOCK` …) are not passed to commands – `MONKEY`, `AUTHOR` or `SESSIONNAME` are; list exceptions |
| `osSandbox`, `osSandboxNetwork`, `osSandboxWritable` | `off`, `false`, – | Linux: `auto`/`bwrap` runs commands in bubblewrap – read-only system, only the project folder and `/tmp` writable, no network |
| `syntaxCheck` | `auto` | Compiler check after every edit (C/C++, Java); `off`, or a map like `{".py": "python -m py_compile {file}"}` |
| `syntaxGate` | `reject` | An edit that adds syntax errors is taken back (`reject`) or kept with the errors reported (`warn`) |
| `javaRelease` | – | `javac --release N` in the check (e.g. `8` for Java 8 projects) |
| `requireReadBeforeEdit` | `true` | An existing file must be read before it is edited, overwritten or deleted |
| `editFormat` | measured per model | Force `tool`, `search_replace`, `whole` or `lines` (`replace_lines` from the start) |
| `readWindow`, `readAhead` | `100` (`800` for 64K+ windows), `true` | Lines per `read_file`; name the definitions the shown code uses |
| `maxToolOutputChars`, `toolOutputPreviewChars` | `8000`, `4000` | Longer output goes to a file; the model sees this much of it |
| `readCache` | `true` | Re-reads of unchanged lines return a short note |
| `mcpToolBudgetTokens` | `1500` | Above this, MCP tools are offered through `mcp_describe` / `mcp_call` |

#### `index`, `embeddings`, `skills`, `mcp`, `lsp`

| Field | Default | Meaning |
|---|---|---|
| `index.include`, `index.exclude` | all tracked files, minus build folders | Glob patterns of files to index |
| `index.maxFileBytes` | `524288` | Larger files are not indexed |
| `index.repoMapTokens` | `2048` | Size of the repo map in the agent's context |
| `index.summaryLanguage` | `en` | Language of the generated summaries and documents (`tr`/`en`) |
| `embeddings.mode`, `endpoint`, `model` | `auto` | Use an embedding model when an endpoint lists one (`off`: BM25 only) |
| `skills.paths`, `disabled`, `includeUser`, `maxPreload` | –, –, `true`, `3` | Extra skill folders, skills to ignore, read `~/.agents/skills` etc., most skills preloaded per agent |
| `mcp.servers` | – | stdio MCP servers: `{"jira": {"command": "node", "args": ["jira-mcp.js"], "readOnlyTools": ["search"]}}`; their tools appear as `mcp__<server>__<tool>` |
| `lsp.servers` | – | `{"clangd": {"command": "clangd", "extensions": [".c", ".cpp", ".h", ".hpp"]}}`; diagnostics after every edit (the compiler check takes over when it cannot start) and the `find_definition` / `find_references` / `rename_symbol` tools. clangd with `--background-index` writes `.cache/clangd` into the project – add it to `.gitignore` |
| `stateDir` | `.kurultay` | Where the state of a project is kept. The default: `~/.kurultay/projects/<project>` – nothing is written into the project. Another folder name: inside each project under that name. A whole path: the place the project folders are kept in |

`jira` and `gitlab` are described in [Jira → merge request](#jira--merge-request).

## Jira → merge request

Issues **assigned to you** whose **description mentions `@kurultay`** (optionally with the repository: `@kurultay{repo:https://gitlab.company.local/team/app.git}`) are done by Kurultay and come back as a GitLab merge request; the merge request link is written under the issue as a comment. Works with Jira Server / Data Center (REST API v2, e.g. 8.x and later) and Jira Cloud, and with GitLab over HTTPS.

```jsonc
// ~/.kurultay/config.json (next to the models); the timings (intervalMinutes, pollSeconds,
// maxWaitMinutes …) have defaults in ~/.kurultay/settings.json
"jira": {
  "url": "https://jira.company.local",
  "token": "${JIRA_TOKEN}"             // personal access token (Server / Data Center 8.14+) …
},
"gitlab": {
  "repo": "https://gitlab.company.local/team/app.git",   // optional when issues say @kurultay{repo:<url>}; not used by the desktop app
  "username": "user.name",
  "token": "${GITLAB_TOKEN}",          // scope "api": push and merge request through the API
  "branchPrefix": "feature/"           // branch = prefix + issue key + the words of the work (command line only)
}
```

**Branch, commit and merge request names.** Before the first run of an issue a model (the helper model when there is one) reads the issue and names the work: a Conventional Commits type and a few simple English words. The branch is the prefix, the issue key and the words – `feature/ABC-12-show-threat-id-column`; the commit and the merge request are titled `feat(ABC-12): show threat id column`, with the issue's own summary and link in the body. The name is kept: follow-ups go on on the same branch, and issues worked on before keep their `prefix + key` branch. Without an answer from a model the branch is `prefix + key` and the title `feat(ABC-12): <summary>` (`fix` when the summary speaks of a bug). `jira.describeBranch: false` turns the words off.

| Command | What it does |
|---|---|
| `kurultay jira` | Looks once: every waiting issue is done one after another |
| `kurultay jira --watch` | Looks again every `intervalMinutes` (log: `~/.kurultay/jira.log`) |
| `kurultay jira startup` | Starts `kurultay jira --watch` when you log in (Windows: a `.cmd` in the Startup folder; Linux: an autostart entry); `--remove` takes it out |
| `kurultay jira --dry-run` | Only lists the issues it would do and the repository of each |
| `kurultay jira --issue ABC-12` | Only this issue (also when it was done before) |
| Console: `/jira`, `/jira run [KEY]`, `/jira startup`, `/jira log` | The same from the interactive console; its start screen shows the Jira and GitLab connection |

### On screen

`/jira run` (and `kurultay jira`) shows every issue under a heading of its own – the key and the summary – with labelled lines and every step of the agent; the console adds its live activity block (model, step, Ctrl+C):

```
── YNAVYS-3883 ──────────────────────────────────────────────────────────
Silah Muhimmat > Atesleme Bilgileri ekranindaki SARP-35 bilgileri ...
  repo     https://gitlab.company.local/yna/gui/vys-gui-krh.git
  branch   kurultay/YNAVYS-3883-show-sarp-35-values → dev (new)
  project  C:\Users\me\.kurultay\projects\yna_gui_vys-gui-krh
  skills   ekran-tablosu
  test     mvn -B verify (from .gitlab-ci.yml)
  analysis the project's analysis is up to date (dev)
   0:12  step 1 · looking at the repository map
   0:40  step 2 · reading AteslemeBilgileriPanel.java
   2:10  still working · waiting for Qwen3.8-Flash-Next-FP8 for 1m 30s
   3:05  step 3 · editing AteslemeBilgileriPanel.java
   4:20  build/tests: passed
  ✓ merge request opened: https://gitlab.company.local/.../merge_requests/41
── Done ─────────────────────────────────────────────────────────────────
  ✓ YNAVYS-3883    merge-request  https://gitlab.company.local/.../merge_requests/41
```

Headings and labels are cyan, times gray, step numbers magenta, warnings yellow (no dim text: a classic Windows console shows it as plain text). After a quiet minute a line says what Kurultay waits for; an outage is one line, not one per retry. Long lines wrap. `~/.kurultay/jira.log` has the same lines in plain text, each with the issue key.

### What happens per issue

1. **Find.** The built-in query is `assignee = currentUser() AND description ~ "kurultay" AND statusCategory != Done`; only issues whose description really contains `@kurultay` are taken.
2. **Repository and target branch.** Written with the mention in the description – `@kurultay{repo:<url>,target_branch:dev}` (written as it comes: spaces after the commas or none, `,` `;` or new lines between them, `:` or `=`, values and keys in straight or curly quotes or JSON-like `{"repo": "…", "target_branch": "dev"}`, `<…>`, `{{…}}` or a pasted Jira link `[…|https://…]`, `( … )` instead of `{ … }`; the target branch also as `target-branch`, `Target Branch`, `targetBranch`, `target`, `branch`, with or without `origin/`) – or the repository as a line `repo: <url>`; else `jira.repos` by project key, else `gitlab.repo` (the desktop app uses only the issue and `jira.repos`: its GitLab settings are for the connection test). What the description does not give is reported first; a target branch the server does not have stops the issue with that message. With every issue naming its repository, `gitlab.repo` is not needed at all; an issue without one gets a comment saying how to name it. The setting is not part of the task text. It is cloned once into `~/.kurultay/jira-work/<repo>` and fetched later. Submodules are checked out in every issue's work tree at the commits its branch wants (recursively, with the same credentials – submodules on the same server need nothing more); one that cannot be fetched is reported and the work goes on without it. Changes the agent makes inside a submodule are not committed (they belong to the submodule's own repository) and are reported. Every issue gets a **work tree of its own** next to it (`~/.kurultay/jira-work/<repo>.issues/ABC-12`, a git worktree – the clone's objects are shared): its changes, session and todo list stay there while other issues are worked on. The index, the analysis, skills and rules come from the repository's project folder (step 4).
3. **Branch.** `gitlab.branchPrefix` + the issue key + the words of the work (`kurultay/ABC-12-show-threat-id-column` by default, `feature/ABC-12-…` with `"feature/"`; a `{key}` in the prefix marks where the key goes, e.g. `"feature/{key}-ai"`). Before the first run a model names the work from the issue – see [Branch, commit and merge request names](#jira--merge-request); the name is kept for follow-ups. A new issue starts from the target branch (`target_branch` of the issue, else `gitlab.targetBranch` on the command line, else the repository's default branch); an issue whose branch is already on the server goes on from there. A prefix git would refuse is reported at start.
4. **Analysis – per repository, not per issue.** The repository's analysis (file summaries, `ARCHITECTURE.md`, flows, project notes) is made in the shared clone at the target branch and kept in its **project folder** `~/.kurultay/projects/<group_project>/`, with the index, skills and rules. The first issue of a repository analyses it once. Every later issue fetches first: when files changed on the target branch, only their summaries are made again (`reanalyzeFiles`, default 30 changed files, makes the whole analysis again); with nothing changed the analysis is used as it is. What an issue changes on its own branch never goes into it. Every issue's work tree starts from the project folder.
5. **Work.** Kurultay works on the summary and description of the issue, and on the comments that mention `@kurultay`, with the project's own `kurultay.config.json` (build/test commands, rules). Meanwhile it reads the issue again every `pollSeconds` (30 s): see [Changing the request](#changing-the-request).
6. **Merge request.** Commit (`feat(ABC-12): show threat id column`, the issue's summary and link in the body), push and a merge request with the same title from the branch to the target branch – through the API with `gitlab.token`, otherwise with GitLab push options (git access is enough). A failing build or test still opens the merge request; its description and the comment say `FAILED`.
7. **Comment** (and, with `jira.transition`, the issue is moved, e.g. to `"In Review"`).
8. **Pipeline** (with `gitlab.token`). Nothing waits for it: every later look at Jira (every `intervalMinutes`) asks GitLab how the merge request's pipeline ended. Passed → a comment. Failed → the failed jobs' logs are read: a failure of the environment (runner, timeout, a dependency or server that cannot be reached, disk, credentials) or a job that fails on the target branch's last pipeline too is not the change's – it is reported, the code is not touched. A failure of the change gets a fix round on the same branch with the log excerpt as its request; the merge request is updated and its new pipeline followed the same way. After `pipelineFixRounds` rounds (2) – or after `pipelineWaitMinutes` (120) without an end – it is left to a person with a comment.

| Outcome | Comment under the issue |
|---|---|
| Merge request opened / updated | The merge request link, branch → target branch, build/test result (`passed`, `FAILED`, `not run`), status and changed files |
| The merge request's pipeline ended | Passed; or failed for reasons outside the change (which); or still failing after the fix rounds, with the log excerpt |
| No change produced | That Kurultay worked on it without a change, and that editing the description or an `@kurultay` comment hands it over again |
| No model answers for `maxWaitMinutes` | That the issue is paused, the work so far is kept and goes on later (written once per pause) |
| No repository for the project | Which settings name a repository |
| Error (clone, push, merge request, models) | The error message, with passwords and tokens masked |

An issue is done once; `"comment": false` turns the comments off. Kurultay's own comments never count as requests.

### Changing the request

There are two ways to change or add to the request, both while Kurultay is working and after the merge request:

- **A comment that mentions `@kurultay`** – e.g. `@kurultay also reject negative values`. Recommended: the description stays the definition of the issue, and the comments show what was asked when.
- **Editing the description.** Kurultay takes the lines that are new or changed and the ones that are gone, not the whole text again.

| When | What Kurultay does |
|---|---|
| While it works on the issue | The change reaches the running agent within `pollSeconds` (30 s): at its next step it reads "the user changed the request", follows the new text from then on and updates its todo list. An agent that was just finishing is told it is not done yet. A change that comes after the agent finished gets one more run before the commit |
| After the merge request | The issue is taken again on the next look. The work goes on **on the same branch, on top of the earlier commits** (no force push): the agent is told the earlier work is on the branch and only the new request is to be done. A new commit, the merge request is updated, and the comment lists what was done on request |

### When no model answers

The agent first moves to another model (see [Resilience](#resilience)). When none answers, Kurultay does not give up: it keeps trying – after a few seconds at first, then at most every `retryMinutes` (5) – for `maxWaitMinutes` (120). Then it writes under the issue that the work is paused, goes on with the next issue, and takes this one again on the next look; in watch mode the assigned issues keep coming round this way.

Paused work goes on **from where it stopped**, not from the beginning. After every agent step Kurultay saves what was done so far – the changed files, the todo list and the agent's last note – in `~/.kurultay/jira-progress/ABC-12.json`. When the issue is taken again, the files are put back into its work tree and the agent is told where the earlier attempt stopped, which items of its todo list were done and what it was doing. The same holds when Kurultay or the PC is stopped in the middle of an issue (Ctrl+C, shutdown): the next start goes on with it. The saved progress is removed once the work is pushed.

### Settings

| `jira.` | Default | Meaning |
|---|---|---|
| `url` | *required* | `https://jira.company.local` or `https://company.atlassian.net` |
| `token` | – | Server / Data Center: personal access token (sent as Bearer). Cloud: API token, with the e-mail address as `username` |
| `username`, `password` | – | User name and password instead of a token |
| `mention` | `@kurultay` | The word in the description that hands an issue to Kurultay; in a comment it asks for more |
| `jql` | assigned to you, mention, not done | Replaces the built-in query |
| `intervalMinutes` | `5` | Minutes between two looks in watch mode |
| `pollSeconds` | `30` | Seconds between two looks at the issue being worked on (a changed description or a new `@kurultay` comment reaches the running work) |
| `maxWaitMinutes` | `120` | When no model answers: minutes to keep trying before the issue is paused (comment, next issue, again on a later look) |
| `retryMinutes` | `5` | Longest pause between two tries while no model answers |
| `analyze` | `true` | Analyse each repository once (first issue) and keep it up to date |
| `reanalyzeFiles` | `30` | Make the whole analysis again when this many files changed on the target branch (fewer: only their summaries) |
| `repos` | – | Project key → repository URL, `"*"` for any other project |
| `comment` | `true` | Write the result as a comment |
| `describeBranch` | `true` | Let a model name the work before the first run: the end of the branch name and the Conventional Commits title of the commit and the merge request |
| `transition` | – | Move the issue to this status or transition after the merge request |

| `gitlab.` | Default | Meaning |
|---|---|---|
| `repo` | – | Repository the work is done in – optional: an issue's `@kurultay{repo:<url>}` (or `jira.repos`) comes first |
| `branchPrefix` | `kurultay/` | Prefix of the branch, joined with the issue key and the words of the work; `{key}` marks where the key goes |
| `targetBranch` | default branch | Branch the merge request targets |
| `token` | – | Personal access token (scope `api`): used for git over HTTPS and for the merge request API |
| `username`, `password` | – | Git over HTTPS without a token (accounts with 2FA or SSO need a token) |
| `url` | from the repository URL | GitLab base URL, when GitLab runs under a path |
| `workDir` | `~/.kurultay/jira-work` | Where the repositories are cloned (and the work tree of each issue is kept) |
| `followPipeline` | `true` | Follow the merge request's pipeline (needs `token`; scope `api` or `read_api`) |
| `pipelineFixRounds` | `2` | Fix rounds for a pipeline that fails because of the change (`0`: only report it) |
| `pipelineWaitMinutes` | `120` | Stop following a pipeline that has not ended after this long |

### Notes

- **Mention as plain text:** typing `@` in a Jira description opens the user picker. When a user named "kurultay" exists and is picked, Jira stores `[~kurultay]` instead of `@kurultay` and the issue is not taken – close the picker with Esc so the text stays plain (or set another `mention`).
- **Build and tests:** when the repository has a CI pipeline (`.gitlab-ci.yml` …), its build and test commands are used (see [`verify`](#verify--what-decides-that-a-task-is-done)). Without a pipeline and without `verify` in the project's `kurultay.config.json` the work is applied unchecked and the comment says `build/tests: not run`.
- **Passwords and tokens:** use `${ENV_VAR}` as above (`setx JIRA_TOKEN "…"` on Windows). Git gets them from an inline credential helper – never written to disk or into the remote URL – and they are masked in messages and comments.
- **Company certificates:** the portable package starts Node with `--use-system-ca`, so certificates in the Windows (or system) store are trusted for Jira, GitLab and the model servers. With your own Node.js start it the same way (`node --use-system-ca bin\kurultay.js …`, Node 22.15 or later); `kurultay jira startup` keeps the flag in the start-up entry. Otherwise set `NODE_EXTRA_CA_CERTS=C:\path\company-ca.pem`. Git uses its own setting (`git config --global http.sslCAInfo …`).
- **First try:** in the console `/jira` (lists, changes nothing), then `/jira run ABC-12`; or from the command line `kurultay jira --dry-run`, `kurultay jira --issue ABC-12`, then `kurultay jira startup`.

## SWE-bench

Patches are generated and graded in separate steps, so the agents can run on the offline machine and the grading (Docker, about 120 GB of images) on any x86_64 machine with internet access.

```bash
# 1. machine with internet: dataset → JSONL, one checkout per instance at its base commit
python -c "from datasets import load_dataset; load_dataset('princeton-nlp/SWE-bench_Verified', split='test').to_json('verified.jsonl')"
kurultay swebench prepare verified.jsonl --dir swe --sample 50 --seed 42      # or --instances a,b
#    copy swe/ to the offline machine (once for every agent you compare: swe-kurultay, swe-other …)

# 2. offline machine: Kurultay → predictions-kurultay-<version>.jsonl (resumable, runs-*.jsonl has time/requests)
kurultay swebench run --dir swe-kurultay --timeout 30

#    another agent on the same checkouts with the same prompts (prompts/<id>.txt), then:
kurultay swebench collect --dir swe-other --name other-agent

# 3. machine with Docker: the official harness
pip install swebench
swebench eval verified -p predictions-kurultay-0.1.1.jsonl --run-id kurultay -j 6
swebench eval verified -p predictions-other-agent.jsonl --run-id other-agent -j 6
```

**Grading on GitHub instead:** put the predictions under `benchmarks/swebench/<run>/` (see its README) and push – the `swebench` workflow grades them with the official harness, commits `results-*.json` and `RESULTS.md`, and adds the table to the latest release's notes. Run the workflow by hand without a folder for a smoke test with the reference patches.

Patches never contain agent state folders (`.kurultay` and those of other agents) and, by default, no test files: the harness applies its own test patch afterwards and an edited test file would stop it from applying (`--keep-tests` keeps them). Any dataset with `instance_id`, `repo`, `base_commit` and `problem_statement` works – SWE-bench Lite, Verified or Multilingual (Java, C/C++ and others).

## Bench

The `bench` workflow (Actions → bench, and automatically after every release) runs the K tasks of `samples/evals/java-inventory` and `cpp-telemetry` and scores them with the same hidden tests; it can run a second, reference agent on the same tasks for comparison. Secrets: `ZAI_API_KEY` (Z.AI GLM, the main model) and `NVIDIA_API_KEY` (free key from build.nvidia.com, the second model family). The repository variable `ZAI_BASE_URL` selects the Z.AI endpoint (default `https://api.z.ai/api/paas/v4`; the GLM Coding Plan uses `https://api.z.ai/api/coding/paas/v4`). Without `ZAI_API_KEY` a NIM model is the main model. Kurultay works with GLM; a NIM model of another family and a small helper are its backup.

Workflow inputs:

| Input | What it does |
|---|---|
| `quick` | One small C++ and one small Java task, 5 minutes per agent – checks the setup before a full run |
| `fault` = `hang` / `error`, `fault_after` | Fault test: a proxy makes the main model stop answering (or answer 503) after N requests in every run; Kurultay has to finish on its backup models |
| `repeat` | Runs every task N times (rows `K3-returns #1`, `#2` …) to tell flaky results from real ones |
| `agents` | Which agents run (comma separated); `solo` is Kurultay with the main model alone and no backup models |
| `minutes`, `tasks`, `model`, `second` | Wall-clock budget per agent and task (default 20), task subset, model overrides |

Every run gets a fresh copy of the project, the same task text and the same wall-clock budget, and the run order is rotated per task. The table reports time, requests, tokens and rate-limit waits; the log shows the models used, the project's own checks and the failing lines of the hidden tests. Results go to `benchmarks/bench/` and into the latest release's notes.

## Rules and skills

| File | Use |
|---|---|
| `.kurultay/rules/*.md` | Rules given to every worker. With `applies_to: "*.java"` (or `globs: ["*.c", "*.h"]`) in the front matter they only apply to matching files |
| `AGENTS.md`, `CLAUDE.md`, `.cursorrules`, `.clinerules/`, `.github/copilot-instructions.md` | Rule files written for other coding tools are read as they are. An `AGENTS.md`/`CLAUDE.md` in a subfolder only applies to files in that folder |
| `.kurultay/PROJECT_NOTES.md` | Generated by `analyze`, editable by hand: commands, code conventions, completion checklist, pitfalls. Added to the context of every task |

### Skills ([Agent Skills](https://agentskills.io) compatible)

A skill is a folder that describes how to do a piece of work: `SKILL.md` (with `name` + `description` in the front matter) and optional `references/`, `scripts/`, `assets/`.

```
.kurultay/skills/add-new-driver/
├── SKILL.md
└── references/interface-rules.md
```

```markdown
---
name: add-new-driver
description: Steps for adding a new hardware driver. Use it for driver work.
keywords: [driver, uart]          # preloaded when the task mentions them
paths: ["src/drivers/**"]         # suggested only while working on these files
# always: true                    # preload for every worker
# disable-model-invocation: true  # only via --skill or $name
# build: make -j8                 # the build command Kurultay checks every change with
# test: make test                 # the test command (both win over the CI pipeline)
---
1. ...
```

**Review skills** – the rules of a merge request review (desktop: *Review*) – are skills with `tag: review`. `languages:` keeps one to merge requests that change files of those languages (`c`, `cpp`, `java`, `kotlin`, `python`, `typescript`, `javascript`, `go`, `rust`, `csharp`, …; without it: every review), `standard:` to the language standard or version the project builds with (`">=17"`, `"<11"`, `"11-17"`, `"17"` – C++ standards compare by their year, so 98 and 03 are older than 11):

```markdown
---
name: team-cpp-review
description: Our C++ review rules – ownership, error codes, the logging macros.
tag: review
languages: [cpp]
standard: ">=17"
---
- No owning raw pointers; `std::unique_ptr` …
```

Kurultay brings review skills of its own – `review-general`, `review-c`, `review-cpp`, `review-cpp-modern` (C++11 and later), `review-cpp-legacy` (before C++11), `review-java`, `review-java-modern` (Java 8 and later), `review-java-legacy`. A skill of yours with one of these names takes its place; `skills.disabled` turns one off.

A skill with `build:` / `test:` gives the project's build and test commands when the configuration has none – an easy way to set them for a Jira repository: a skill in its project folder (desktop: *Skills › Project*). The configuration's `verify.build` / `verify.test` still win; the log says where the commands came from.

- **Jira work**: a repository's own skill folders (committed in it) are used, plus the project folder `~/.kurultay/projects/<group_project>/skills/` – put skills there that belong to the repository but not into it (the issue header shows the folder and the skills found). `~/.kurultay/skills` holds skills for every project. Rules work the same way (`~/.kurultay/projects/<group_project>/rules/*.md`).
- **Where they are read from**: `.kurultay/skills`, `.agents/skills`, `.claude/skills`, `.codex/skills`, `.qwen/skills`, `.goose/skills`, `.opencode/skills`, `.github/skills`, `skills/`, `~/.agents/skills` and `~/.claude/skills` in the home directory, plus `skills.paths`. Skills written for other agents work as they are. Old single-file `.md` skills are supported too.
- **Progressive loading**: models first get only a list of names + descriptions; when needed a model opens the body with the `skill` tool and extra files with `skill_file`. Context is not wasted on small local models.
- **Selection priority**: `--skill a,b` and `$name` in the task text > `always` > `keywords` > skills the plan assigned to a subtask (`--approve-plan`). Lexically related ones are marked as "suggested". Skills with `paths` are announced when a worker touches those files.
- **Report**: which worker used which skill and why is listed in `REPORT.md`. `kurultay skills` validates the name/description rules.


## Generated files (`.kurultay/`)

```
CAPABILITIES.md                      readable copy of the capability profile (the profile itself: ~/.kurultay/capabilities.json)
index/index.json                     symbols, graph, PageRank, summaries (incremental)
index/vectors.json                   embedding vectors per code chunk (when an embedding model exists)
ARCHITECTURE.md, INDEX.md            architecture summary and file index
modules/*.md                         module documents
flows/NN-*.md                        end-to-end flow documents (steps, source lines, Mermaid)
PROJECT_NOTES.md                     project notes the agents read on every task
skills/<name>/SKILL.md               project skills
sessions/<id>/                       plan.json, events.jsonl, session.json, changes.diff, REPORT.md, trajectories.jsonl (verified runs)
```

## Security

- Agents can only read and write files inside the project root. `.git` and `.kurultay` are protected.
- Commands are filtered by `tools.denyPatterns`. By default commands such as `rm -rf /`, `mkfs`, `dd`, `git push` and `curl | sh` are refused. With `tools.commandPolicy: "allow"` only allow-listed commands run (every `&&`, `|`, `;` segment is checked separately; `$(…)`, redirection outside the project and `rm`/`cp`/`mv`/`mkdir`/`touch`/`ln` with a path outside the project are refused). `tools.allowCommands: false` disables commands entirely.
- Environment variables holding API keys, tokens and passwords are not passed to model commands (`tools.scrubEnv`, exceptions in `tools.envPassthrough`).
- On Linux, `tools.osSandbox: "auto"` runs commands inside bubblewrap: read-only system, only the project folder and `/tmp` writable, no network.
- The agent's commands run in the project folder. They cannot reach servers (the command policy; with the OS sandbox on Linux also no network), and what they change in the folder is part of what Discard puts back.
- With `confirmMerge: true` you are asked before changes are applied to the project. With `--dry-run` the result is left as `changes.diff` only.

## Using it as a library

```ts
import { createApp, loadOrBuildIndex, Orchestrator } from 'kurultay';
const app = await createApp({ root: '/my/project' });
const { index } = loadOrBuildIndex(app);
const report = await new Orchestrator(app.root, app.config, app.router, app.materializer, index, app.bus)
  .run('Task text');
```

## Sample projects and task suites

[`samples/`](samples/) contains two medium-sized, deliberately buggy projects for trying Kurultay with your own models:
a **Java 8 inventory/order** system (dependency-free `Build.java`, a JDK is enough) and a **C++17 telemetry** library (CMake + CTest, ASan/UBSan).
Each has 8 bug and 2 feature tasks ([java](samples/java-inventory/TASKS.md), [c++](samples/cpp-telemetry/TASKS.md), written as user reports), hidden acceptance tests and reference solutions:

```bash
kurultay eval samples/evals/java-inventory
kurultay eval samples/evals/cpp-telemetry --validate
```

## Limitations and roadmap

- The symbol extractor is regex/heuristic based so that no native build is needed (C, C++, Java, Kotlin, C#, Python, JS/TS, Go, Rust). An LSP server can be connected for precise diagnostics; optional `web-tree-sitter` (WASM) is on the roadmap.
- **No IDE plug-in** (VS Code/JetBrains). Kurultay works as a desktop app, terminal console, CLI, web dashboard and library; IDE integration was deliberately left out of scope.
- The desktop app reaches the models, Jira and the GitLab API like the browser does: through the Windows proxy settings and certificate store. Git (clone, push) uses git's own settings (`git config --global http.proxy …`); on Windows Kurultay's git commands use the Windows certificate store (`http.sslBackend schannel`) unless you chose a backend yourself (`KURULTAY_GIT_SCHANNEL=0` turns it off). When the revocation list cannot be reached: `git config --global http.schannelCheckRevoke false`.
- The desktop app's exe is not code-signed: Windows SmartScreen asks once (*More info → Run anyway*); a company signing certificate removes the question.
- The MCP client supports only the stdio transport and tools (`tools/*`); no resources, prompts or HTTP transport.
- OS-level command isolation (bubblewrap) is Linux-only; on Windows/macOS the command policy is what limits the agent's commands.
- With local models, quality is bounded by the models themselves: Kurultay keeps the work going and checks it with your build and tests, but it cannot make a weak model solve a task it cannot solve. A red result is `incomplete` and the report shows the failing checks. `kurultay eval` measures your models (and `--mode multi` against the default) on your own task suites.

## Development and tests

```bash
npm ci
npm test                  # unit + integration + CLI (≈430 tests)
npm run lint              # ESLint (floating promises, unused code, unsafe patterns)
npm run test:unit         # unit tests only
npm run test:integration  # integration against mock multi-model LLM servers
npm run test:cli          # runs the real CLI end to end as a child process
npm run test:package      # offline packaging + install without internet + portable launcher
npm run test:coverage     # coverage thresholds: lines ≥ 96%, branches ≥ 88%, functions ≥ 94%
node scripts/fetch-agents.mjs && npm run test:agents   # each bundled agent's contract tests
```

| Layer | What is tested |
|---|---|
| `test/unit` | Work in the project folder (files on disk at once, what commands change, the journal and the checkpoint, one task per folder), compiler check (gcc/clang/javac, compile_commands, Windows paths), command policy and environment scrubbing, learned model statistics and the json_schema fallback, console usage meter; checkpoints, conversation storage, Markdown renderer, status line and activity indicator, git helpers; console plumbing (key parsing, bracketed paste, line editor, history, suggestion menu, line wrapping, screen), router (selection, retry, circuit breaker, first-token / silence timeouts and quarantine, auth/context errors, recovery wait, timeouts, cancellation, concurrency limit), OpenAI client (SSE, reasoning, tool-call deltas, error classification, headers), tools and security (path escapes, denied commands, read-only), overlay / 3-way merge / crash recovery, edit parsers, symbol extraction for 9 languages, import resolution, scanner, index, council (anonymity, independent reviewer, no self-votes, test evidence first, P0–P3 priority, text ranking fallback), planner, verification, configuration, skill discovery/validation/selection, front matter, loop guard, syntax check, read-before-write guard, CRLF/Unicode editing, Retry-After, folder-scoped rules |
| `test/integration` | Evaluation harness, plan approval / budget / resume, MCP and LSP (with fake servers), semantic search (fake embeddings), context budget and truncation recovery; interactive console (session storage, resume, branching, rewind, git worktree; LLM panel, start without a workspace and `/workspace`, automatic index/probe/analysis, the Jira display, question vs. task, confirmation, settings and endpoint editing, completion, Ctrl+C, token/context display), agent loop (native/text/XML tool calls, rejected tools, toolshim, permanent failover from a hung model with history conversion, idling, step limit, loop/error stop, skill preloading and tool loading, condenser and its fallback, model dropouts), orchestrator (split + dependencies, iterations, build fixing, independent re-review of fixes, conflicts, confirmation, rules, crash recovery, cancellation), probe (ladder, embedding filter, unreachable endpoints), analysis (batches, fault tolerance, incrementality), dashboard and terminal |
| `test/cli` | console (over a pipe), `init`, `probe`, `index`, `analyze` (flow documents, project notes), `skills`, `run` (`--skill`, `--req`, `--approve-plan`, `--max-tokens`, `--resume`), `ask`, `map`, `search`, `status`, `stats`; exit codes and error messages |
| `test/agents` | One contract per bundled agent, against the real agent program and a scripted model: the ACP handshake and the pinned version, an answer through the gateway with the local key only, a file written with the agent's own tool, a command asked first (refused: it does not run; allowed: it runs), Stop, switching the model, the Kurultay MCP tool, resuming the session after a restart, nothing written into the project or the user's home, every outgoing connection refused by the fence. In CI each agent runs on Linux and Windows |
| `test/package` | `npm pack` contents, installation without a registry, portable bundle with an embedded Node |
| `desktop/test` | The desktop app in its real window (Electron, Playwright): every screen and button against mock models, a fake Jira and GitLab and a local repository – settings and their tests, theme, sessions (a conversation: question, plan, "do it"; diff, Discard – also after an edit by hand –, stop, model choice), status marks and usage bars, Jira issues run to the merge request, the Jira work keeping its model, skills, merge request reviews and local reviews (Apply, Discard, Fix with the agent). In CI it runs on the packaged app on Linux and Windows |

The desktop app's service (`src/desktop`: work log, settings, checks, skills, sessions, Jira, model usage and the model kept for the Jira work) is covered by `test/unit/desktop.test.ts` and `test/integration/desktop.test.ts`; the window test runs with `npm run build`, then `cd desktop && npm ci && npm test` (Linux without a display: `xvfb-run -a npm test`).

### GitHub Actions

Three workflows:

**Release tests** (`.github/workflows/ci.yml`) – on every push, and the gate of every release (about 25 minutes):

```
static checks (types, ESLint, package contents) ─┬─ unit         (Linux/Windows × Node 20/22)
                                                 ├─ integration  (Linux/Windows × Node 20/22)
                                                 ├─ CLI          (Linux/Windows)
                                                 ├─ sample projects (JDK 8 + GCC: 20 tasks --validate)
                                                 ├─ build detection (Linux/Windows)
                                                 ├─ bundled agents (each agent × Linux/Windows: contract tests)
                                                 ├─ desktop app (Linux/Windows: package, window tests on the packaged app,
                                                 │  portable exe / AppImage)
                                                        └─┬─ coverage gate
                                                          └─ offline packages (Linux/Windows → artifacts)
                                                                └─ release (GitHub Release: cli + desktop files) – the latest one
                                                                   only with [scenarios]: a pre-release
                                                                      └─ scenarios with real models
                                                                            └─ latest release (when none failed)
```

- *Build detection*: sample projects without any build command, on Linux and Windows – C++ with CMake (with and without `CMakePresets.json`), Java with Maven (`samples/java-maven`), each also with a CI pipeline whose command takes a value from outside (`cmake --preset $PRESET`, `mvn package -P%PLATFORM%`). Kurultay must find the build and the project must build and pass its tests with it. Locally: `npm run build && node scripts/build-detect-check.mjs [cases]`.
- *Scenarios with real models* (`samples/scenarios/scenarios.json`): requests and projects like the ones the app meets at work, driven through the desktop app's own service – Task / Plan / Ask, Implement, Pause, messages while the agent works, a model that stops answering, missing submodules, folders with spaces and Turkish letters, the model tests. Every turn's log is audited (`scripts/scenario-audit.mjs`); the logs go to the branch `scenario-logs`. About five hours, on free model servers, so they do not run for every release: only for one whose commit message has `[scenarios]` beside `[release]` – a release that changes how the agent works (its loop, the router, the analysis, the prompts), not one of the desktop or the packaging. Such a release is published as a pre-release once the tests above pass, the scenarios run against it, and it becomes the latest release when none failed (a provider outage: re-run the failed job, or *Run workflow › latest* with its tag). By hand, any time: *Run workflow › scenarios*. Main model: the `ZAI_API_KEY` secret, second and helper models: `NVIDIA_API_KEY`.

**Cutting a release:** push a tag such as `v0.3.1`, or bump the version in `package.json` and push to `main` with `[release]` in the commit message. Once the release tests pass, the Linux/Windows command-line packages and the desktop app are attached to a GitHub release – the latest one at once, or with `[scenarios]` a pre-release that becomes the latest after the scenarios. Failing tests show up as error annotations; result and coverage tables appear in the job summary.

**Benchmark** (`.github/workflows/bench.yml`, by hand, *suite*):
- *compare* – Kurultay against another coding agent on the comparison tasks (`samples/evals`), with the same models, time and hidden tests; `baseline` compares two Kurultay versions.
- *speed* – the full measurement of every model (speed, parallel requests, tools, JSON).
- *swebench* – grading of SWE-bench predictions with the official harness (also runs by itself when a predictions file is pushed).
- *inspect* – prints files of a comparison run to the log.

**Real-world problems** (`.github/workflows/real-world.yml`, by hand): real bugs from public repositories (`samples/real-world/problems.json`) – memory safety in C, a UDP batch send that skips datagrams, a forked child crashing on its parent's threads, float formatting, log rotation, locale-dependent parsing, a quadratic slowdown under ABI constraints, incremental JSON parsing, shared mutable state, slice aliasing in Go, order of initialisation in Python – and a few looks into a problem where only the root cause is asked (Plan, no change; graded by the answer naming what the upstream fix changed). Each project is checked out at the parent of its upstream fix; Kurultay works on it like a user asks it (a Task through the desktop app's service). Its change is graded on a clean copy with the upstream fix's own tests, which the agent never sees, and its log is audited – the logs (branch `real-world-logs`) show how it worked and what to improve. The problems run in parts (`c-systems` – C libraries close to embedded and systems work, `cpp-libraries`, `java-libraries`, `go-python`) one after another, every week by themselves, and each part is compared with its last full run (`TREND.md`, the job summary); *validate* checks the catalog itself (the tests fail without a change and pass with the upstream fix). Locally: `node scripts/scenarios.mjs --catalog samples/real-world/problems.json --group cpp-libraries [--validate]`.

Licence: MIT
