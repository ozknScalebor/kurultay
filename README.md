# Kurultay

**Offline coding with ready-made agents on every local LLM you have – and the work goes on when one of them stops answering.**

Give it your OpenAI-compatible endpoints and API keys. Kurultay:

1. **Measures every model.** Context window, tool calling, JSON, speed, concurrency and coding accuracy are measured once, and each model gets a score per role.
2. **Lets a ready-made coding agent do the work.** A session, a Jira issue and a review are done by a coding agent bundled with Kurultay – OpenCode by default, Goose, Cline, Oh My Pi and one more ([THIRD-PARTY-AGENTS.md](THIRD-PARTY-AGENTS.md)). The agent reads the project, edits, runs the build and the tests itself; Kurultay starts it, talks to it over the Agent Client Protocol and shows its steps.
3. **Connects the agent to all your models through one local gateway.** The agent never sees the real endpoints or keys: it talks to `127.0.0.1` with a key of its own run. The gateway uses one model at a time, and a model that hangs, fails or gets much slower than usual is quarantined – the request goes on on the next one.
4. **Keeps everything on the machine.** The agents are the publishers' own builds, pinned and shipped in the packages – nothing is installed or downloaded on the target. Every outgoing connection of an agent is refused and recorded; nothing of Kurultay or of the agents is written into your project.
5. **Takes Jira issues to merge requests and reviews GitLab merge requests.** Issues assigned to you that mention `@kurultay` are done one after another in a work tree of their own, on a branch named after the work, and come back as a merge request with a comment on the issue. Merge requests – or what is not committed in a local project – are reviewed by an agent that cannot change anything.

Use it as a **desktop app** (a portable `.exe` for Windows, an AppImage for Linux – sessions per project, Jira issues, reviews, skills and settings with tests, every run as a step-by-step work log), from the **command line** (the agent's own terminal interface, `run`, `ask`, `jira`), or as a **library**.

Kurultay itself has **no npm runtime dependencies** and needs Node.js ≥ 20 (the desktop app and the portable packages bring their own). No Python, Docker, CDN or telemetry.

> The name: a *kurultay* is the assembly where decisions were taken together in the Turkic-Mongol tradition. Here, the members of the assembly are your LLMs – one speaks at a time, the others step in when it falls silent.

The screens, reports and messages are in English; tasks and questions can be written in any language the models understand.

---

## How it fits together

```mermaid
flowchart LR
  U["Desktop session · kurultay run / tui · Jira issue · review"] --> K["Kurultay"]
  K -- "ACP over stdio" --> A["bundled agent<br/>(OpenCode, Goose, Cline, Oh My Pi …)"]
  A -- "OpenAI API, local key" --> G["Kurultay gateway<br/>127.0.0.1"]
  G --> R{"router: one model at a time"}
  R --> M1["model 1"]
  R -. "stops answering → next" .-> M2["model 2"]
  R -. .-> M3["helper / model 3"]
  A -. "any other connection" .-> F["fence: refused + recorded"]
```

- **The agent** is a separate program in the package (`vendor/agents/`, `resources/app/core/vendor/agents` in the app). Kurultay starts it per project, gives it the project folder, the skills and rules you wrote in Kurultay and the build/test commands it knows, and asks it to do the work over ACP: sessions, its steps and plan, permission requests, Stop, resuming a session after a restart.
- **Permissions.** In a desktop session the agent asks before it runs a command (*Settings › Agents › Ask before*: commands, everything, or nothing); edits inside the project folder are not asked. Jira work asks nothing (nobody is there to answer): the agent is told to decide by itself and say what it assumed. A review and `kurultay ask` are read-only.
- **The gateway** gives the agent the models that can work with an agent (native tool calls, a window of at least 16K tokens), keeps the model of the Jira work away from sessions, counts every request per model and moves a request to another model when one stops answering (see [Resilience](#resilience)).
- **Kurultay's own tools.** A small MCP server (`kurultay` in the agent's list) gives the agent the tools of its run – the reviewer's `review_comment`, for example. They only record things in Kurultay, so they are never asked.
- **Where the agents keep their state.** Each agent keeps its settings, sessions and caches per project in `~/.kurultay/projects/<project>/agents/<agent>/` – never in the project or the user's home.

### Resilience

- **When a model stops answering** (no first token within 180 s plus time for long prompts, 90 s of silence in the stream, 10 min in total): the model is **quarantined** (2 min, growing up to 16 min on repeats) and the request goes to the next model whose window fits.
- **When the connection drops** requests are retried with backoff. If every model is down, Kurultay waits and tries again; a Jira issue is paused after `jira.maxWaitMinutes` and taken up later.
- **When the server answers `429`/`503` + `Retry-After`** Kurultay waits as long as asked; `requestsPerMinute` spaces requests for rate-limited providers.
- **Truncated answers** (`finish_reason=length`): cut-off JSON or tool calls are asked again with a larger `max_tokens`; plain text is continued where it stopped.
- **Nothing is lost, everything can be put back**: Kurultay records the project folder before every turn of a session (in its own folder, never in the project). When the turn ends, is stopped or the app was closed in the middle of it, the turn shows what changed, and **Discard** puts every file back and removes the files it made; a file you changed since is named first and left alone unless you say otherwise.

---

## Installation (air-gapped)

On a machine with internet access:

```bash
git clone https://github.com/ozknScalebor/kurultay.git
cd kurultay
npm ci            # build tools only (typescript, eslint)
node scripts/fetch-agents.mjs     # the bundled agents → vendor/agents/ (pinned in agents.lock.json)
npm test          # unit, integration and CLI tests against mock LLM servers
npm run pack:offline
```

This creates a `release/` folder:

- `kurultay-<version>-cli-portable-<os>-<arch>/`: for machines **without Node.js**. It contains a Node runtime and the bundled agents; run `./kurultay` (`kurultay.cmd` on Windows). Build it on the same OS and architecture as the target.
- `kurultay-<version>-cli.tgz`: `npm install -g ./kurultay-<version>-cli.tgz`. It is platform-neutral and does not carry the agents: point `KURULTAY_AGENTS_DIR` at a `vendor/agents` folder (from the portable package or `fetch-agents.mjs`).

Prebuilt packages for Linux x64 and Windows x64 are attached to every [GitHub release](https://github.com/ozknScalebor/kurultay/releases) – the command-line packages (`kurultay-cli.tgz`, `kurultay-cli-portable-win32-x64.zip`, `kurultay-cli-portable-linux-x64.tar.gz`) and the desktop app (`Kurultay.exe`, `Kurultay-desktop-x86_64.AppImage`, below); their names carry no version, the release says which one it is. Copy them to the closed network on a USB stick and you are done.

### The bundled agents

The agents are the publishers' own released builds, pinned by version and checksum in `agents.lock.json`; `node scripts/fetch-agents.mjs [agent] [--platform=linux-x64|win32-x64]` downloads and checks them on a connected machine. They keep their own licenses (MIT and Apache License 2.0), are not modified, and each license text ships with the agent (`licenses/agents/`). See [THIRD-PARTY-AGENTS.md](THIRD-PARTY-AGENTS.md).

## Desktop app

**Kurultay.exe** (Windows, portable – no setup: copy it anywhere and start it; **Kurultay.json** beside it is its update file) and **Kurultay-desktop-x86_64.AppImage** (Linux) are attached to every release. They carry Kurultay and everything it needs; the target computer needs no internet and no Node.js. The app uses the same `~/.kurultay/config.json`, `settings.json`, capability profile, Jira state and skills as the command line, so both can be used side by side. The window has no frame of its own: the title bar is the app's, with the system's buttons on the right.

- **Layout.** One sidebar on the left: Kurultay and **New session** on top, under them the places as icons – *Projects*, *Jira*, *Queue*, *Review*, *Ask*, *Notes*, *Skills* – with **search** and **open a project folder**; the logo leads back to the work list. The work list shows everything Kurultay works on in groups – *In work* (sessions that run, Jira issues that run, wait in the queue or are paused, reviews), *Waiting* (Jira issues not started) and *Done* – each with its project and branch, its Jira issue or merge request (or the lines a session changed), and how long ago it moved; the search narrows it by title, project, branch or issue. A place's own panel takes the list's room (Projects: the projects with their sessions, one click opens one; Jira: the issues; Review; Ask; Skills; Settings). At the bottom: how busy each model is, Settings, and Jira and GitLab with their marks. The sidebar folds to a thin strip (open it again, a new session, a mark while something works) from the button beside New session; a session's or an issue's details on the right fold from the button at the right of its head (both remembered). A project or a session is deleted from the panel (asked first): a session with what its runs kept on disk; a project with its sessions and what Kurultay keeps about it – the project's own files stay, a folder Kurultay made itself goes whole. The look: warm charcoal (or warm paper in the light theme), rounded cards, Inter and JetBrains Mono.
- **Sessions.** Pick the project under the box (or open a folder with the button beside it) and write – a question, a request for a plan, a change. The work is done by the **bundled agent** chosen in *Settings › Agents* (OpenCode by default; the menu beside *Run* and *Review* picks another one for one run); there is no mode to choose: the agent reads from the message what is asked. **A session is one conversation with its agent**: the agent keeps the conversation in its own session, Kurultay keeps which one belongs to the session and resumes it when the app opens again (a session of an earlier version tells its turns once). Kurultay has no analysis or index of its own any more – the agent finds its way in the project; what Kurultay still does once per run of the app is compare the branch with its remote (again after 30 minutes at the earliest) and check the submodules. A new agent session is given the skills and rules written in Kurultay for the project (the *always* ones in full, the others by name with their file). A turn shows the agent's steps in plain words in one card (an edit with the lines it added and removed, a command with its output), folded to its line when the turn is done; under them the agent's reply, and while it works a line with what it does now and **Stop**; under the turn the model and the time. **The agent asks before it runs a command** – the question stands in the session (*Allow*, *Always allow* for the rest of the session, *Reject*); edits in the project folder are not asked. The box: **+** puts a skill in the message, then the project and its branch, the model (*Auto* names the one it takes now; a model that cannot call tools or whose window is too small for an agent is said so in the turn and another one works) and send. On the right the **Session** card: how full the agent's context was at its last request, the project, its branch and the agent, the agent's plan as the todo list, the changes with View diff and Discard, the skills given and the full log. Kurultay records the folder before every turn (in its own folder, never in the project): when the work is done or stopped – or the app was closed in the middle of it – the turn shows what changed, **View diff**, and **Discard**, which puts every file back as it was before the task and removes the files it made; a file you changed since is named first and left alone unless you say otherwise. The agent hears that the change is gone with the next message. A message written while the agent works is the next turn. The sessions of each project are listed under it in the sidebar.
- **At a glance.** Every Jira issue and every session in the sidebar has a mark: green – done, orange – running, red – failed, hollow – waiting (to run, for your answer, paused or stopped). Under the models: how busy each one is – the requests in flight from every run of the app out of its parallel capacity, as a bar (green, orange from 60 %, red from 90 %), with who uses it on hover and the issue the Jira work runs on it.
- **Models: the Jira work first.** Jira issues are done one at a time, on the best model of the measured profile. A project session never uses the model the Jira work runs on: *Auto* takes the best free one; **Model** in the composer chooses one for the session (with its usage, speed, first token, tool calls, code edit and context, like the Settings table) – the Jira work's model cannot be chosen while it runs. When the Jira work needs a session's model later, the session moves to another one and says so in its log; a chosen model is tried again from the next task on. With a single model, project sessions wait until the Jira work is done. The models are kept apart only between the runs of the app – a `kurultay jira` started in a console at the same time does not know about them.
- **Jira Issues.** The issues assigned to you that mention `@kurultay`, with their state (waiting, running, paused, merge request, failed), a refresh button, *Watch every N min* and *Run all waiting*. An issue opens its work log – *Prepare* (fetch, work tree, submodules), *Project*, *Agent*, *Build & tests*, *Deliver* (commit, push, merge request, comment) – next to its description, todo list and details. Every issue names its repository and target branch in its description: `@kurultay{repo:<url>,target_branch:dev}`; what it does not give is shown above the description and is the first line of its log (without `target_branch` the repository's default branch is used; without `repo` the work cannot start).
- **Notes.** A clarification or an extra goal on top of an issue's description: the box under its work log, *+ Add note* on its row in Jira, or the *Notes* page. A note written while the agent works is given to it in one more run when its current run ends; an issue that waits takes its notes when it runs (a new note makes a finished issue wait again). The Notes page lists them all – waiting, in use, done – and deletes them, except one the agent is working on.
- **Ask.** Questions with no project: the model answers from what it knows, nothing is read or changed. They are kept and listed by day (Today, Yesterday, then the date).
- **Queue.** *Queue* on an issue (or *Queue all waiting*) puts it in a queue – and *Add to queue* on a merge request its review; the issues and reviews in it are done one after another by themselves – when one is done the next one starts, also after the app was closed and opened again. The *Queue* page shows them in order (move up, move down, take off), the one running with its stage, and what the done ones came to (merge request, no change, failed) with a link to the merge request. *Stop* on the running issue pauses the queue; *Go on* continues it.
- **Review.** The open merge requests of your GitLab (every project the token sees; needs *Settings › GitLab*: the address or a repository, and a token with the scope `api`), in groups: *Unreviewed* – nobody commented yet –, *Reviewed* – somebody did (the server's own notes like "added 1 commit" do not count) –, *Changed since review* – new commits after a Kurultay review –, and *Draft – not published*. Two lists and a box on top: the project (each with how many open merge requests it has), then the kind – all, the ones you are reviewer or assignee of, your own – and words of the title, project or author, searched in what the two lists leave. A merge request in the middle shows what was said on it, in order: each discussion with its file and line, its replies, *Resolved*, and which comments are Kurultay's.
  - **Review** lets the models review it: Kurultay fetches the merge request's branch into a work tree of its own (`~/.kurultay/reviews/`), so the reviewer – one agent that cannot change anything – reads the change *in the project*: the code around it, its callers, the headers. It gets the change with the new file's line numbers, what was already said (not to repeat it), and the **review skills** of the change: the languages are taken from the changed files and the standard each is built with from the project's own build files (`CMAKE_CXX_STANDARD`, `-std=`, `maven.compiler.release`, a bundle's `Bundle-RequiredExecutionEnvironment`, …), skills for another language or standard are left out by rule, and of the rest the model picks by name and description. Each finding stands on a line of the change with a severity (blocker, major, minor, nit), the lines around it and – when the fix is short and certain – the corrected code. The model is chosen as for a session: the one the Jira work uses stays with it, a review takes the fastest of the others.
  - **By hand it is a draft**: nothing is sent until you press *Publish* – edit a comment, its severity or its suggested code, take one out, change the summary, or *Discard* all of it. **From the queue** (*Add to queue*) it is reviewed when its turn comes and published at once.
  - **On GitLab** each finding is a comment on its line (the suggestion as GitLab's own block: one click applies it), then one closing comment with the summary, the counts, the languages and the skills. Every comment ends with "— Kurultay". A line the server does not take gets its comment on the merge request with `file:line` in front. Kurultay never approves or merges.
  - **Again after new commits**: *Review the changes* looks only at the files that changed since the reviewed commit and does not say again what it said before.
- **Review, Local.** *GitLab | Local* on top of the Review panel. *Local* reviews a project open in the app, on this computer – nothing goes to GitLab, and it needs no GitLab settings. The panel lists the open projects with their branch and how many files are changed (no filters). A project's review looks at **what is not committed** (the default – new files too) or at **this branch against** another one (its commits and what is not committed). The reviewer reads the project in its folder and cannot change it; nothing of the review is written into the project, and git's staging is left as it is. Its findings stand under the lines of the change, file by file. A finding with a fix has **Apply** (the fix goes into the file while the line still reads as it did at the review; findings below it move with the line count), **Apply all** applies every open fix, and **Discard** puts the files the fixes changed back as they were – a file you changed since is left alone and named. A finding without a fix has **Fix with the agent**: it goes as a message to a session of the project (the same session for the next one). No fix is applied or put back while a session works in the folder.
  - The comments are written in Turkish (*Settings › GitLab › Language of the comments*); code and names stay as they are.
- **Work log.** Every stage heading of the Jira work folds and unfolds (in a Jira issue: *Collapse all* / *Expand all* above the log); the agent's steps are in it in plain words, and its plan is the todo list beside it.
- **Pause, Clean.** *Pause* stops a running issue so that *Resume* goes on from where it stopped. *Clean* (on the issue's screen, asked first) deletes what Kurultay fetched for it on this computer: the issue's work tree, and – when no other issue uses the repository – its clone and its project folder (the repository's skills and rules). Global skills, the branch and the merge request on the server stay; the issue can then be run again from the start (*Run* – the watch does not start it by itself), and an emptied `jira-work` goes too. The question is asked in the app's own dialog; what cannot be deleted because a program keeps a file open is named.
- **When the app opens** it tests Jira, GitLab and the models (quick test) by itself. The models' marks in the sidebar are grey until that test ends, with *Testing the models …* above them for that time; then each mark is green or red, and follows the work from there (a model that stops answering in the middle of a task turns red, with the reason on hover; one that answers again turns green). **While the models are tested no new work starts**: the boxes of a session and of Ask are closed and say so, and the Jira queue and watch, and a turn queued behind another wait and go on by themselves when the test ends (*Settings › Models › Stop* ends a test early). A quick test lets a model be silent for 30 seconds (an answer must begin within that time and may not pause longer) and asks a silent model twice; a model with a red mark is not the one new work waits for first. The bar under each model shows how much of its measured speed it gives now – the tokens it produces per second over every run of the app, against the speed the profile or the quick test measured (without a measurement: requests in flight of its parallel capacity).
- **Updates.** The Windows exe updates itself from a download server, e.g. a Confluence or Jira attachment: *Update file* (Settings › General, `update.url`) is the address of **Kurultay.json**, and **Kurultay.exe** sits next to it. Both are attached to every release – upload the two side by side (the same file names, so the address always serves the latest one). The app reads Kurultay.json when it opens and every 6 hours (`update.check`; *Check now* looks at any time). A newer `version` is downloaded next to the running exe (`Kurultay.exe.download`) and checked against the file's `size` and `sha256`. The running portable exe keeps its own file locked, so the new one takes its place once the app has closed: a bar says the new version is ready – **Restart now** closes the app, a small script waits until the exe is free, puts the new one in place and starts it (when a task runs, it asks first – the task stops and can be continued); **Later** leaves it until you close Kurultay, and the next start opens the new version. A wrong or broken download never replaces anything. The server is asked without a sign-in first; when it wants one (HTTP 401/403, or a sign-in page instead of the file), the token in the `CONFLUENCE_TOKEN` environment variable (or `update.token`) is sent as `Authorization: Bearer` – a Confluence personal access token – and then with the Jira user name (or `update.user`) as user name and token. The folder of the exe has to be writable. Kurultay.json looks like this (`node scripts/update-manifest.mjs Kurultay.exe` writes it):

  ```json
  {"version": "0.3.12", "exe": "Kurultay.exe", "sha256": "<SHA-256 of the exe>", "size": 97508046, "notes": "- what changed", "published": "2026-12-10T09:00:00Z"}
  ```

  `exe` is relative to Kurultay.json's address (or a full URL); the AppImage and the command line are not updated this way – the app only says that a new version is there.
- **Never frozen.** Kurultay itself (the agents, git, the Jira and GitLab work) runs in a process of its own; the window only shows it, so it stays responsive during long steps. `KURULTAY_IN_PROCESS=1` runs it in the window's process as before.
- **Skills.** Global skills (every project) and the skills of one project: write, switch off, load always, keywords, delete, import a folder. A new agent session gets the *always* ones in full and the others by name and description with their file. Skills a repository carries itself (`.agents/skills`, `.claude/skills`…) are shown read-only – the agent finds those by itself.
- **Settings**, each with a test: the model server and the models (*Quick test* – every model once: answers, first token, speed, tool calls, context – and *Full probe*, the capability profile the gateway works with), **Agents** (which agent works in sessions, on Jira issues and in reviews, the Jira model, what is asked before, the build and test commands, skills and MCP servers; each agent with *Check* – started, the handshake, stopped – and **Agent Core**: every setting of the agent's own, from its pinned version, with the ones Kurultay decides locked and the reason, and *What it starts with* – its files, options and environment), Jira (server, sign-in, the query, comment permission, transition) and GitLab (server, token scope and expiry, repository access, git over HTTPS with git's whole error and its likely cause, target branch, submodules) – the repository and target branch on the GitLab tab are for this test only, the Jira work takes them from each issue, the token is used for the work too; Jira and GitLab have a mark each in the sidebar (Jira's follows its last test or, when newer, the last read of the issues); every setting of `settings.json` – on the tab it belongs to (model requests on Models, Jira timings on Jira, the pipeline on GitLab, everything else on General with a search box), each with an ⓘ that says what it does, which values it takes, its default and where it is kept; a dark and a light theme.

Build it yourself: `npm run build`, then in `desktop/`: `npm ci` and `npm run dist` (`node scripts/build.mjs --dir` for an unpacked folder). `npm test` in `desktop/` drives every screen and button of the real window against mock models and a fake Jira/GitLab (on Linux without a display: `xvfb-run -a npm test`).

## Command line

```bash
cd /my/project
kurultay init                 # kurultay.config.json; templates for rules, skills, review_rules.md in ~/.kurultay/projects/<project>
kurultay probe                # once: the capability profile → ~/.kurultay/capabilities.json
kurultay                      # the agent's own terminal interface, on Kurultay's models (same as: kurultay tui)
kurultay run "Add DMA support to the UART driver; existing tests must pass"
kurultay run --continue "and the tests too"
kurultay ask "Where are the UART interrupts handled?"
```

| Command | What it does |
|---|---|
| `kurultay` / `kurultay tui [--agent <name>]` | The agent's own terminal interface (OpenCode's, Goose's, …) with Kurultay's gateway as its model – model fallback works there too. Without a terminal the bare command prints help |
| `kurultay run "<task>"` | The agent does the task in the project folder: its answer on stdout, its steps on stderr. It asks before commands (`y` allow, `a` always, `n` reject; without a terminal: refused); `--yes` asks nothing, `--continue` goes on with the last conversation, `--agent opencode\|qwen\|goose\|cline` picks the agent. Exit code 2 when the agent did not finish |
| `kurultay ask "<question>"` | The agent reads the project and answers; nothing changes and nothing is asked |
| `kurultay probe [--model a,b] [--deep] [--quick] [--minimal]` | Measures the models again and saves the profile. Standard: 2 coding + 2 editing tasks, context up to 32K, 1→2→4 parallel requests; `--deep` up to 256K and 16 parallel requests; `--minimal` about 4 requests per model |
| `kurultay jira …` | See [Jira → merge request](#jira--merge-request) |
| `kurultay eval <suite>` | Quality with hidden tests: the agent does every task in a fresh copy (`--agent`, `--tasks a,b`, `--repeat N` for pass@k and pass^k, `--out`, `--keep`, `--validate`, `--score <folder>`, `--history`) |
| `kurultay swebench prepare\|run\|collect` | See [SWE-bench](#swe-bench) |
| `kurultay init` | Creates the project configuration and rule/skill templates; guesses build/test commands (CMake, Meson, Maven, Gradle, Cargo, Go, npm, pytest, Make) |
| `kurultay skills` | Lists and validates the skills; `skills new <name> --description "..."` creates one |
| `kurultay status` | The models and the bundled agents (version, in the package, what each is used for) |
| `kurultay mock [--port 9100]` | A fake OpenAI-compatible server for trying things out |

The commands of the old agent (`console`, `index`, `analyze`, `map`, `search`, `rewind`, `stats`, `trajectories`) are gone and say so. On some company PCs Node runs in a window of its own that closes as soon as the command ends: `kurultay --pause …` (or `KURULTAY_PAUSE=1`) waits for Enter. Old Windows consoles get plain ASCII (`--ascii`, `KURULTAY_ASCII=1`).

## Configuration

### Where the settings live

| File | Used for |
|---|---|
| `~/.kurultay/settings.json` | Every setting with its default – model timeouts, the agents, build and tests, skills, MCP servers, Jira and GitLab timings, updates – written on the first start and completed with the settings a newer version adds (the values in it are never changed), so they can be found and changed; the desktop app's Settings screen edits it and explains each one. An empty text means "not set", `auto` and `0` mean "Kurultay decides" where the setting says so. Lowest priority: the files below win |
| `~/.kurultay/config.json` | What has to be entered: the models and keys, Jira and GitLab access – for every project. Copy [`config_template.json`](config_template.json) there and fill it in. `KURULTAY_HOME` moves the folder |
| `<project>/kurultay.config.json` (or `config.json` in the project's folder under `~/.kurultay/projects/`) | Project settings: build/test commands, rules. **Without endpoints it extends the user file** – the project only carries what is its own. With endpoints it replaces the user file |
| `--config <file>` | An explicit file (CI, the bench); the project's own file is still merged on top of it |
| `~/.kurultay/` (the rest) | One layout for the desktop app and the command line: `console.json` (recent projects), `sessions/` (the app's sessions), `jira-state.json` (the issues, and whether Jira is watched), `jira.log`, `jira-logs/` (each issue's work log), `jira-progress/`, `jira-work/` (the clones and work trees), `projects/` (each project's skills, rules and the agents' own state), `checks.json` (the last connection tests). Files of versions up to 0.2.4 in `~/.kurultay/desktop/` are moved there once |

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
    "devstral-small-2",
    "gpt-oss-120b",
    { "id": "glm-4.5-air", "apiKey": "another-key" }    // a model with its own key
  ],
  "verify": { "build": "cmake --build build -j", "test": "ctest --test-dir build" }
}
```

- The gateway picks the model by the probe's scores; the other models take over when it stops answering.
- **`verify`** gives the agent the project's build and test commands (*Build and tests of this project* in its first message). Without them Kurultay takes them from the project's CI pipeline or build system when it can.
- Examples: [`examples/kurultay.config.simple.json`](examples/kurultay.config.simple.json), [`examples/kurultay.config.full.json`](examples/kurultay.config.full.json).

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
  }
}
```

A model is addressed as `name@endpoint` (or just `name` when it is unique). An endpoint without `models` lists its models with `GET /models`; embedding and reranker models are left out of the coding work automatically. Helper models only do their roles – `fast` (naming the branch of a Jira issue, short structured answers) and `summarizer`; they never get the agent's work unless no other model is reachable.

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
| `apiKey` | the endpoint's | Key for this model only |
| `contextWindow` | probe / server / model family | Context size in tokens (when the server reports none and the family is unknown) |
| `maxOutputTokens` | model dependent | Upper limit for one answer |
| `nativeTools` | probe | Force native tool calling on or off – an agent needs it |
| `roles`, `rolesOnly` | probe scores | Pin roles (`coder`, `fast`, `summarizer`, …); `rolesOnly` uses the model only for them |
| `temperature`, `preset`, `thinking`, `extraBody` | publisher preset | Sampling of the model's requests; `thinking: true` keeps a hybrid model's hidden reasoning on |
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
| `quickStructured` | `true` | Short structured answers are asked without hidden thinking |

#### `agents` – who does the work

| Field | Default | Meaning |
|---|---|---|
| `agents.session`, `agents.jira`, `agents.review` | `opencode` | The agent of a desktop session, of the Jira work and of reviews: `opencode`, `qwen`, `goose`, `cline`, `omp` |
| `agents.jiraModel` | the best one an agent can use | The model kept for the Jira work while it runs |
| `agents.permissions` | `ask-commands` | What the agent of a session asks before: `ask-commands`, `ask-all`, `auto` |
| `agentCore.<agent>` | – | The agent's own settings (*Settings › Agents › Agent Core*); the ones Kurultay decides (the gateway, telemetry, updates, permissions, MCP) are refused |
| `verify.build`, `verify.test`, `verify.lint` | from the CI pipeline / build system | The project's commands, told to every new agent session |
| `skills.paths`, `skills.disabled`, `skills.includeUser` | –, –, `true` | Extra skill folders, skills to leave out, also the user's own folders (`~/.agents/skills` …) |
| `mcp.servers` | – | The user's stdio MCP servers, given to every agent run: `{"tracker": {"command": "node", "args": ["mcp.js"]}}` (`enabled: false` keeps one without starting it) |
| `stateDir` | `.kurultay` | Where the state of a project is kept. The default: `~/.kurultay/projects/<project>` – nothing is written into the project |

**Build and test commands when none are configured.** A skill may give them in its front matter (`build:` / `test:`); otherwise Kurultay reads the project's CI pipeline – `.gitlab-ci.yml` (with its local `include:` files), `.github/workflows/*.yml`, `azure-pipelines.yml`, `bitbucket-pipelines.yml`, `.drone.yml`, `.woodpecker.yml` – and takes the commands of the build and test tools (Maven, Gradle, CMake/CTest, Make, Meson, npm, dotnet, Go, Cargo, pytest …), leaving out deploy, publish, container and install steps; a command with a variable the pipeline does not set waits for `verify.variables`. Without a usable pipeline the project's build system decides (CMake presets for this OS, Maven/`mvnw`, Gradle, Meson, .NET, Cargo, Go, npm scripts, pytest, Make). `kurultay init` writes what it found into the project file.

Old settings of Kurultay's own agent (`orchestrator`, `tools`, `index`, `embeddings`, `lsp`, the analysis and the context ladder) are ignored; the desktop app names them and removes them from `settings.json` when it saves.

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
| `kurultay jira --agent goose` | The agent of the Jira work for this run (default: `agents.jira`) |

### On screen

`kurultay jira` shows every issue under a heading of its own – the key and the summary – with labelled lines (repository, branch, project folder, skills, build/test commands) and the agent's steps; `~/.kurultay/jira.log` has the same lines in plain text, each with the issue key.

### What happens per issue

1. **Find.** The built-in query is `assignee = currentUser() AND description ~ "kurultay" AND statusCategory != Done`; only issues whose description really contains `@kurultay` are taken.
2. **Repository and target branch.** Written with the mention in the description – `@kurultay{repo:<url>,target_branch:dev}` (written as it comes: spaces after the commas or none, `,` `;` or new lines between them, `:` or `=`, values and keys in straight or curly quotes or JSON-like `{"repo": "…", "target_branch": "dev"}`, `<…>`, `{{…}}` or a pasted Jira link `[…|https://…]`, `( … )` instead of `{ … }`; the target branch also as `target-branch`, `Target Branch`, `targetBranch`, `target`, `branch`, with or without `origin/`) – or the repository as a line `repo: <url>`; else `jira.repos` by project key, else `gitlab.repo` (the desktop app uses only the issue and `jira.repos`: its GitLab settings are for the connection test). What the description does not give is reported first; a target branch the server does not have stops the issue with that message. With every issue naming its repository, `gitlab.repo` is not needed at all; an issue without one gets a comment saying how to name it. The setting is not part of the task text. It is cloned once into `~/.kurultay/jira-work/<repo>` and fetched later. Submodules are checked out in every issue's work tree at the commits its branch wants (recursively, with the same credentials – submodules on the same server need nothing more); one that cannot be fetched is reported and the work goes on without it. Changes the agent makes inside a submodule are not committed (they belong to the submodule's own repository) and are reported. Every issue gets a **work tree of its own** next to it (`~/.kurultay/jira-work/<repo>.issues/ABC-12`, a git worktree – the clone's objects are shared): its changes, session and todo list stay there while other issues are worked on. Skills and rules come from the repository's project folder `~/.kurultay/projects/<group_project>/`.
3. **Branch.** `gitlab.branchPrefix` + the issue key + the words of the work (`kurultay/ABC-12-show-threat-id-column` by default, `feature/ABC-12-…` with `"feature/"`; a `{key}` in the prefix marks where the key goes, e.g. `"feature/{key}-ai"`). Before the first run a model names the work from the issue – see [Branch, commit and merge request names](#jira--merge-request); the name is kept for follow-ups. A new issue starts from the target branch (`target_branch` of the issue, else `gitlab.targetBranch` on the command line, else the repository's default branch); an issue whose branch is already on the server goes on from there. A prefix git would refuse is reported at start.
4. **Work.** The bundled agent (`agents.jira`) works on the summary and description of the issue and on the comments that mention `@kurultay`, in the issue's work tree, on the model kept for the Jira work. Nobody answers questions here: commands and edits in the work tree are allowed, anything else is refused, and the agent is told to decide with a sensible assumption and say what it assumed. Meanwhile Kurultay reads the issue again every `pollSeconds` (30 s): see [Changing the request](#changing-the-request).
5. **Merge request.** Commit (`feat(ABC-12): show threat id column`, the issue's summary and link in the body), push and a merge request with the same title from the branch to the target branch – through the API with `gitlab.token`, otherwise with GitLab push options (git access is enough). A failing build or test still opens the merge request; its description and the comment say `FAILED`.
6. **Comment** (and, with `jira.transition`, the issue is moved, e.g. to `"In Review"`).
7. **Pipeline** (with `gitlab.token`). Nothing waits for it: every later look at Jira (every `intervalMinutes`) asks GitLab how the merge request's pipeline ended. Passed → a comment. Failed → the failed jobs' logs are read: a failure of the environment (runner, timeout, a dependency or server that cannot be reached, disk, credentials) or a job that fails on the target branch's last pipeline too is not the change's – it is reported, the code is not touched. A failure of the change gets a fix round on the same branch with the log excerpt as its request; the merge request is updated and its new pipeline followed the same way. After `pipelineFixRounds` rounds (2) – or after `pipelineWaitMinutes` (120) without an end – it is left to a person with a comment.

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
| While it works on the issue | Kurultay sees the change within `pollSeconds` (30 s). When the agent's run ends, the change is one more run on top of the work so far (up to three), before the commit |
| After the merge request | The issue is taken again on the next look. The work goes on **on the same branch, on top of the earlier commits** (no force push): the agent is told the earlier work is on the branch and only the new request is to be done. A new commit, the merge request is updated, and the comment lists what was done on request |

### When no model answers

The gateway first moves the requests to another model (see [Resilience](#resilience)). When none answers, Kurultay does not give up: it keeps trying – after a few seconds at first, then at most every `retryMinutes` (5) – for `maxWaitMinutes` (120). Then it writes under the issue that the work is paused, goes on with the next issue, and takes this one again on the next look; in watch mode the assigned issues keep coming round this way.

Paused work goes on **from where it stopped**: the issue's work tree keeps what the agent did, and the next run starts on top of it. The same holds when Kurultay or the PC is stopped in the middle of an issue.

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
- **Build and tests:** the agent runs them itself and says how they went; the commands it is told come from `verify`, a build skill, the CI pipeline or the build system (see [`agents`](#agents--who-does-the-work)).
- **Passwords and tokens:** use `${ENV_VAR}` as above (`setx JIRA_TOKEN "…"` on Windows). Git gets them from an inline credential helper – never written to disk or into the remote URL – and they are masked in messages and comments.
- **Company certificates:** the portable package starts Node with `--use-system-ca`, so certificates in the Windows (or system) store are trusted for Jira, GitLab and the model servers. With your own Node.js start it the same way (`node --use-system-ca bin\kurultay.js …`, Node 22.15 or later); `kurultay jira startup` keeps the flag in the start-up entry. Otherwise set `NODE_EXTRA_CA_CERTS=C:\path\company-ca.pem`. Git uses its own setting (`git config --global http.sslCAInfo …`).
- **First try:** `kurultay jira --dry-run` (lists, changes nothing), `kurultay jira --issue ABC-12`, then `kurultay jira startup` – or the *Jira* place of the desktop app.

## SWE-bench

Patches are generated and graded in separate steps, so the agents can run on the offline machine and the grading (Docker, about 120 GB of images) on any x86_64 machine with internet access.

```bash
# 1. machine with internet: dataset → JSONL, one checkout per instance at its base commit
python -c "from datasets import load_dataset; load_dataset('princeton-nlp/SWE-bench_Verified', split='test').to_json('verified.jsonl')"
kurultay swebench prepare verified.jsonl --dir swe --sample 50 --seed 42      # or --instances a,b
#    copy swe/ to the offline machine (once for every agent you compare: swe-kurultay, swe-other …)

# 2. offline machine: the bundled agent → predictions-kurultay-<version>.jsonl (resumable)
kurultay swebench run --dir swe-kurultay --timeout 30 --agent opencode

#    another agent on the same checkouts with the same prompts (prompts/<id>.txt), then:
kurultay swebench collect --dir swe-other --name other-agent

# 3. machine with Docker: the official harness
pip install swebench
swebench eval verified -p predictions-kurultay-0.1.1.jsonl --run-id kurultay -j 6
swebench eval verified -p predictions-other-agent.jsonl --run-id other-agent -j 6
```

**Grading on GitHub instead:** put the predictions under `benchmarks/swebench/<run>/` (see its README) and push – the `swebench` workflow grades them with the official harness, commits `results-*.json` and `RESULTS.md`, and adds the table to the latest release's notes. Run the workflow by hand without a folder for a smoke test with the reference patches.

Patches never contain agent state folders (`.kurultay` and those of other agents) and, by default, no test files: the harness applies its own test patch afterwards and an edited test file would stop it from applying (`--keep-tests` keeps them). Any dataset with `instance_id`, `repo`, `base_commit` and `problem_statement` works – SWE-bench Lite, Verified or Multilingual (Java, C/C++ and others).

## Rules and skills

| File | Use |
|---|---|
| `~/.kurultay/projects/<project>/rules/*.md` | Rules for the project, given in full to every new agent session |
| `AGENTS.md`, `CLAUDE.md`, the agent's own files | Read by the agent itself, as it always does |

### Skills ([Agent Skills](https://agentskills.io) compatible)

A skill is a folder that describes how to do a piece of work: `SKILL.md` (with `name` + `description` in the front matter) and optional `references/`, `scripts/`, `assets/`. The skills you write in Kurultay (desktop: *Skills*; `~/.kurultay/skills` for every project, `~/.kurultay/projects/<project>/skills` for one) are given to a new agent session: the `always: true` ones in full, the others by name and description with the file to read when one applies. Skills a repository carries itself (`.agents/skills`, `.claude/skills`, `.opencode/skills` …) are the agent's to find.

```markdown
---
name: add-new-driver
description: Steps for adding a new hardware driver. Use it for driver work.
# always: true                    # given in full to every new session
# build: make -j8                 # the project's build command (when the configuration has none)
# test: make test                 # its test command
---
1. ...
```

**Review skills** – the rules of a review (desktop: *Review*) – are skills with `tag: review`. `languages:` keeps one to changes of those languages (`c`, `cpp`, `java`, `kotlin`, `python`, `typescript`, `javascript`, `go`, `rust`, `csharp`, …), `standard:` to the language standard the project builds with (`">=17"`, `"<11"`, `"11-17"`). Kurultay brings `review-general`, `review-c`, `review-cpp`, `review-cpp-modern`, `review-cpp-legacy`, `review-java`, `review-java-modern`, `review-java-legacy`; a skill of yours with one of these names takes its place, `skills.disabled` turns one off. Skills with `tag: deliver` say how branches, commits and merge requests are named for the Jira work.

## Security

- **No internet for the agents.** Every agent runs behind a local proxy that refuses all outgoing connections and records what was tried (telemetry, update checks, model catalogs, web tools); the machine's own proxy settings are not passed on. The agents reach only Kurultay's gateway on `127.0.0.1`, with a key that is valid for their run alone.
- **No real keys for the agents.** The endpoints' addresses and API keys stay in Kurultay; the agent's settings that would change them are locked.
- **What is asked.** A desktop session asks before commands (or before everything, *Settings › Agents*); the Jira work refuses anything outside its work tree; reviews and `ask` are read-only.
- **Nothing in the project.** Kurultay and the agents keep their state in `~/.kurultay/`; the project only gets the agent's work.
- **Git credentials** come from an inline credential helper – never written to disk or into a remote URL – and are masked in messages and comments.

## Using it as a library

```ts
import { createApp, cliRun } from 'kurultay';
const app = await createApp({ root: '/my/project' });
const r = await cliRun(app, 'Task text', { agent: 'opencode', permissions: 'auto', write: (t) => process.stdout.write(t) });
console.log(r.stop, r.agent);
```

`AgentHost`, `AgentRuntime` and `LlmGateway` are exported too, for running an agent on your own terms.

## Sample projects and task suites

[`samples/`](samples/) contains two medium-sized, deliberately buggy projects for trying Kurultay with your own models: a **Java 8 inventory/order** system (dependency-free `Build.java`, a JDK is enough) and a **C++17 telemetry** library (CMake + CTest, ASan/UBSan). Each has 8 bug and 2 feature tasks ([java](samples/java-inventory/TASKS.md), [c++](samples/cpp-telemetry/TASKS.md), written as user reports), hidden acceptance tests and reference solutions:

```bash
kurultay eval samples/evals/java-inventory --agent opencode
kurultay eval samples/evals/cpp-telemetry --validate
```

## Limitations

- **The agents decide how the work is done.** Kurultay picks the models, keeps the agent offline and does the Jira and GitLab work; how well a task is solved depends on the agent and, above all, the models. `kurultay eval` measures both on your own task suites.
- **An agent needs a model with native tool calls and a window of at least 16K tokens**; smaller models still answer the probe and short structured requests.
- **No IDE plug-in.** Kurultay works as a desktop app, a command line and a library.
- The desktop app reaches the models, Jira and the GitLab API through the Windows proxy settings and certificate store. Git uses its own settings (`git config --global http.proxy …`); on Windows Kurultay's git commands use the Windows certificate store (`http.sslBackend schannel`) unless you chose a backend yourself (`KURULTAY_GIT_SCHANNEL=0` turns it off).
- The desktop app's exe is not code-signed: Windows SmartScreen asks once (*More info → Run anyway*).

## Development and tests

```bash
npm ci
node scripts/fetch-agents.mjs   # the bundled agents (for the agent contract tests and the packages)
npm test                        # unit + integration + CLI against mock LLM servers and a scripted ACP agent
npm run lint                    # ESLint
npm run test:coverage           # coverage thresholds: lines ≥ 96%, branches ≥ 88%, functions ≥ 94%
npm run test:agents             # each bundled agent's contract tests, against the real agent program
npm run test:package            # offline packaging + install without internet + portable launcher
```

| Layer | What is tested |
|---|---|
| `test/unit` | The gateway (keys, the kept Jira model, failover, usage, Kurultay's tools), the ACP driver and permission policies, the agent specs and Agent Core, the fence, checkpoints, router and OpenAI client, the probe, CI pipeline and build detection, skills, reviews, the desktop service parts, configuration |
| `test/integration` | The desktop service end to end with a scripted ACP agent: sessions, questions, Stop, Discard, the Agents tab, the Jira work through the agent to the merge request, reviews (GitLab and local), the eval and SWE-bench harnesses |
| `test/cli` | The real CLI as a child process: `init`, `probe`, `skills`, `status`, `tui`, `run` (`--continue`, `--agent`, `--yes`), `ask`, `eval`, `jira`, `swebench`; exit codes and error messages |
| `test/agents` | One contract per bundled agent, against the real agent program and a scripted model: the ACP handshake and the pinned version, an answer through the gateway with the local key only, a file written with the agent's own tool, a command asked first, read-only, Stop, switching the model, the Kurultay MCP tool, resuming after a restart, nothing written into the project or the user's home, every outgoing connection refused. In CI each agent runs on Linux and Windows, also from the packaged app |
| `test/package` | `npm pack` contents, installation without a registry, portable bundle with an embedded Node |
| `desktop/test` | The desktop app in its real window (Electron, Playwright): every screen and button against mock models, a fake Jira and GitLab and a local repository. In CI it runs on the packaged app on Linux and Windows |

### GitHub Actions

**Release tests** (`.github/workflows/ci.yml`) run on every push and gate every release: static checks, unit, integration and CLI tests (Linux/Windows), sample projects, build detection, the bundled agents' contracts, the desktop app (packaged, window tests, portable exe / AppImage), the coverage gate and the offline packages. **Cutting a release:** push a tag such as `v0.5.0`, or bump the version in `package.json` and push to `main` with the release marker in the commit message; once the tests pass, the command-line packages and the desktop app are attached to a GitHub release.

**Benchmark** (`.github/workflows/bench.yml`, by hand) and **real-world problems** (`.github/workflows/real-world.yml`) run with real models; the SWE-bench workflow grades pushed predictions with the official harness.

Licence: MIT
