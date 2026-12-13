# Desktop app

**Kurultay.exe** (Windows, portable – no setup: copy it anywhere and start it; **Kurultay.json** beside it is its update file) and **Kurultay-desktop-x86_64.AppImage** (Linux) are attached to every release. They carry Kurultay and everything it needs; the target computer needs no internet and no Node.js. The app uses the same `~/.kurultay/config.json`, `settings.json`, capability profile, Jira state and skills as the command line, so both can be used side by side. The window has no frame of its own: the title bar is the app's, with the system's buttons on the right.

## Layout

One sidebar on the left: Kurultay and **New session** on top, under them the places as icons – *Projects*, *Jira*, *Queue*, *Review*, *Ask*, *Notes*, *Skills* – with **search** and **open a project folder**; the logo leads back to the work list. The work list shows everything Kurultay works on in groups – *In work* (sessions that run, Jira issues that run, wait in the queue or are paused, reviews), *Waiting* (Jira issues not started) and *Done* – each with its project and branch, its Jira issue or merge request (or the lines a session changed), and how long ago it moved; the search narrows it by title, project, branch or issue. A place's own panel takes the list's room (Projects: the projects with their sessions, one click opens one; Jira: the issues; Review; Ask; Skills; Settings). At the bottom: how busy each model is, Settings, and Jira and GitLab with their marks. The sidebar folds to a thin strip (open it again, a new session, a mark while something works) from the button beside New session; a session's or an issue's details on the right fold from the button at the right of its head (both remembered). A project or a session is deleted from the panel (asked first): a session with what its runs kept on disk; a project with its sessions and what Kurultay keeps about it – the project's own files stay, a folder Kurultay made itself goes whole. The look: warm charcoal (or warm paper in the light theme), rounded cards, Inter and JetBrains Mono.

## Sessions

Pick the project under the box (or open a folder with the button beside it) and write – a question, a request for a plan, a change. The work is done by the **bundled agent** chosen in *Settings › Agents* (OpenCode by default; the menu beside *Run* and *Review* picks another one for one run); there is no mode to choose: the agent reads from the message what is asked. **A session is one conversation with its agent**: the agent keeps the conversation in its own session, Kurultay keeps which one belongs to the session and resumes it when the app opens again (a session of an earlier version tells its turns once). Kurultay has no analysis or index of its own any more – the agent finds its way in the project; what Kurultay still does once per run of the app is compare the branch with its remote (again after 30 minutes at the earliest) and check the submodules. A new agent session is given the skills and rules written in Kurultay for the project (the *always* ones in full, the others by name with their file). A turn shows the agent's steps in plain words in one card (an edit with the lines it added and removed, a command with its output), folded to its line when the turn is done; under them the agent's reply, and while it works a line with what it does now and **Stop**; under the turn the model and the time. **The agent asks before it runs a command** – the question stands in the session (*Allow*, *Always allow* for the rest of the session, *Reject*); edits in the project folder are not asked. The box: **+** puts a skill in the message, then the project and its branch, the model (*Auto* names the one it takes now; a model that cannot call tools or whose window is too small for an agent is said so in the turn and another one works) and send. On the right the **Session** card: how full the agent's context was at its last request, the project, its branch and the agent, the agent's plan as the todo list, the changes with View diff and Discard, the skills given and the full log. Kurultay records the folder before every turn (in its own folder, never in the project): when the work is done or stopped – or the app was closed in the middle of it – the turn shows what changed, **View diff**, and **Discard**, which puts every file back as it was before the task and removes the files it made; a file you changed since is named first and left alone unless you say otherwise. The agent hears that the change is gone with the next message. A message written while the agent works is the next turn. The sessions of each project are listed under it in the sidebar.

## A plan and its comments

When the agent answers with a numbered list and changes nothing, the answer is shown as a **plan card**. Each step has **Comment**: the comment stands under the step (*Edit*, *Delete*), is counted on the card and in the Session card's *Plan*, and is kept with the session. **Revise the plan (N)** sends the comments to the agent as one message – it writes the plan again and changes no files; **Do it** asks for the work, with the comments when there are some. A plan that was handed on says so and takes no more comments; only the last turn's plan has the buttons, and not while the agent works.

## Comments on lines of a change

**View diff** shows the changes file by file with the numbers of their lines (a list of the files on the left when there are several). The **+** beside a line – a new one, or one the change removed – opens a comment on it; the comments stand under their lines (*Edit*, *Delete*) and are kept with the session. **Send N comments to the agent** hands them over as one message, with the file, the line and its code; while the agent works they become its next turn. **Clear comments** throws them away. Comments on changes that were discarded cannot be sent, and comments on older changes are dropped when newer ones come.

## The Git panel

The Session card has two tabs: **Session** and **Git** (the tab is remembered). Git shows the project's branch and how it stands against its upstream (↑ commits of yours, ↓ commits of the server's, as last fetched), the changed files with their status and line counts (renamed, new, deleted, binary, conflicted), **Stage all** and a box per file to stage it, the commit message with **Write it with the agent** (a model writes it from what is staged, the Conventional Commits way) and **Commit N files**, and the last commits. **Pull** fetches and brings the branch up to its upstream only when that adds commits – a diverged branch is left to you; **Push** pushes the branch (one without an upstream gets it); **Branch ▾** switches to another local branch (git refuses when a change would be lost). A server that asks for a sign-in is answered in the panel – the user name and password or token are kept in memory only, never written down; GitLab's token from the settings is tried first on its host. Nothing changes the repository while a session works in the folder. A turn that ends reads the repository again.

## At a glance

Every Jira issue and every session in the sidebar has a mark: green – done, orange – running, red – failed, hollow – waiting (to run, for your answer, paused or stopped). Under the models: how busy each one is – the requests in flight from every run of the app out of its parallel capacity, as a bar (green, orange from 60 %, red from 90 %), with who uses it on hover and the issue the Jira work runs on it.

## Models: the Jira work first

Jira issues are done one at a time, on the best model of the measured profile. A project session never uses the model the Jira work runs on: *Auto* takes the best free one; **Model** in the composer chooses one for the session (with its usage, speed, first token, tool calls, code edit and context, like the Settings table) – the Jira work's model cannot be chosen while it runs. When the Jira work needs a session's model later, the session moves to another one and says so in its log; a chosen model is tried again from the next task on. With a single model, project sessions wait until the Jira work is done. The models are kept apart only between the runs of the app – a `kurultay jira` started in a console at the same time does not know about them.

## Jira Issues

The issues assigned to you that mention `@kurultay`, with their state (waiting, running, paused, merge request, failed), a refresh button, *Watch every N min* and *Run all waiting*. An issue opens its work log – *Prepare* (fetch, work tree, submodules), *Project*, *Agent*, *Build & tests*, *Deliver* (commit, push, merge request, comment) – next to its description, todo list and details. Every issue names its repository and target branch in its description: `@kurultay{repo:<url>,target_branch:dev}`; what it does not give is shown above the description and is the first line of its log (without `target_branch` the repository's default branch is used; without `repo` the work cannot start).

## Notes

A clarification or an extra goal on top of an issue's description: the box under its work log, *+ Add note* on its row in Jira, or the *Notes* page. A note written while the agent works is given to it in one more run when its current run ends; an issue that waits takes its notes when it runs (a new note makes a finished issue wait again). The Notes page lists them all – waiting, in use, done – and deletes them, except one the agent is working on.

## Ask

Questions with no project: the model answers from what it knows, nothing is read or changed. They are kept and listed by day (Today, Yesterday, then the date).

## Queue

*Queue* on an issue (or *Queue all waiting*) puts it in a queue – and *Add to queue* on a merge request its review; the issues and reviews in it are done one after another by themselves – when one is done the next one starts, also after the app was closed and opened again. The *Queue* page shows them in order (move up, move down, take off), the one running with its stage, and what the done ones came to (merge request, no change, failed) with a link to the merge request. *Stop* on the running issue pauses the queue; *Go on* continues it.

## Review

The open merge requests of your GitLab (every project the token sees; needs *Settings › GitLab*: the address or a repository, and a token with the scope `api`), in groups: *Unreviewed* – nobody commented yet –, *Reviewed* – somebody did (the server's own notes like "added 1 commit" do not count) –, *Changed since review* – new commits after a Kurultay review –, and *Draft – not published*. Two lists and a box on top: the project (each with how many open merge requests it has), then the kind – all, the ones you are reviewer or assignee of, your own – and words of the title, project or author, searched in what the two lists leave. A merge request in the middle shows what was said on it, in order: each discussion with its file and line, its replies, *Resolved*, and which comments are Kurultay's.

### Running a review

**Review** lets the models review it: Kurultay fetches the merge request's branch into a work tree of its own (`~/.kurultay/reviews/`), so the reviewer – one agent that cannot change anything – reads the change *in the project*: the code around it, its callers, the headers. It gets the change with the new file's line numbers, what was already said (not to repeat it), and the **review skills** of the change: the languages are taken from the changed files and the standard each is built with from the project's own build files (`CMAKE_CXX_STANDARD`, `-std=`, `maven.compiler.release`, a bundle's `Bundle-RequiredExecutionEnvironment`, …), skills for another language or standard are left out by rule, and of the rest the model picks by name and description. Each finding stands on a line of the change with a severity (blocker, major, minor, nit), the lines around it and – when the fix is short and certain – the corrected code. The model is chosen as for a session: the one the Jira work uses stays with it, a review takes the fastest of the others.

### By hand it is a draft

: nothing is sent until you press *Publish* – edit a comment, its severity or its suggested code, take one out, change the summary, or *Discard* all of it. **From the queue** (*Add to queue*) it is reviewed when its turn comes and published at once.

### On GitLab

each finding is a comment on its line (the suggestion as GitLab's own block: one click applies it), then one closing comment with the summary, the counts, the languages and the skills. Every comment ends with "— Kurultay". A line the server does not take gets its comment on the merge request with `file:line` in front. Kurultay never approves or merges.

### Again after new commits

: *Review the changes* looks only at the files that changed since the reviewed commit and does not say again what it said before.

## Review, Local

*GitLab | Local* on top of the Review panel. *Local* reviews a project open in the app, on this computer – nothing goes to GitLab, and it needs no GitLab settings. The panel lists the open projects with their branch and how many files are changed (no filters). A project's review looks at **what is not committed** (the default – new files too) or at **this branch against** another one (its commits and what is not committed). The reviewer reads the project in its folder and cannot change it; nothing of the review is written into the project, and git's staging is left as it is. Its findings stand under the lines of the change, file by file. A finding with a fix has **Apply** (the fix goes into the file while the line still reads as it did at the review; findings below it move with the line count), **Apply all** applies every open fix, and **Discard** puts the files the fixes changed back as they were – a file you changed since is left alone and named. A finding without a fix has **Fix with the agent**: it goes as a message to a session of the project (the same session for the next one). No fix is applied or put back while a session works in the folder.

The comments are written in Turkish (*Settings › GitLab › Language of the comments*); code and names stay as they are.

## Work log

Every stage heading of the Jira work folds and unfolds (in a Jira issue: *Collapse all* / *Expand all* above the log); the agent's steps are in it in plain words, and its plan is the todo list beside it.

## Pause, Clean

*Pause* stops a running issue so that *Resume* goes on from where it stopped. *Clean* (on the issue's screen, asked first) deletes what Kurultay fetched for it on this computer: the issue's work tree, and – when no other issue uses the repository – its clone and its project folder (the repository's skills and rules). Global skills, the branch and the merge request on the server stay; the issue can then be run again from the start (*Run* – the watch does not start it by itself), and an emptied `jira-work` goes too. The question is asked in the app's own dialog; what cannot be deleted because a program keeps a file open is named.

## When the app opens

it tests Jira, GitLab and the models (quick test) by itself. The models' marks in the sidebar are grey until that test ends, with *Testing the models …* above them for that time; then each mark is green or red, and follows the work from there (a model that stops answering in the middle of a task turns red, with the reason on hover; one that answers again turns green). **While the models are tested no new work starts**: the boxes of a session and of Ask are closed and say so, and the Jira queue and watch, and a turn queued behind another wait and go on by themselves when the test ends (*Settings › Models › Stop* ends a test early). A quick test lets a model be silent for 30 seconds (an answer must begin within that time and may not pause longer) and asks a silent model twice; a model with a red mark is not the one new work waits for first. The bar under each model shows how much of its measured speed it gives now – the tokens it produces per second over every run of the app, against the speed the profile or the quick test measured (without a measurement: requests in flight of its parallel capacity).

## Updates

The Windows exe updates itself from a download server, e.g. a Confluence or Jira attachment: *Update file* (Settings › General, `update.url`) is the address of **Kurultay.json**, and **Kurultay.exe** sits next to it. Both are attached to every release – upload the two side by side (the same file names, so the address always serves the latest one). The app reads Kurultay.json when it opens and every 6 hours (`update.check`; *Check now* looks at any time). A newer `version` is downloaded next to the running exe (`Kurultay.exe.download`) and checked against the file's `size` and `sha256`. The running portable exe keeps its own file locked, so the new one takes its place once the app has closed: a bar says the new version is ready – **Restart now** closes the app, a small script waits until the exe is free, puts the new one in place and starts it (when a task runs, it asks first – the task stops and can be continued); **Later** leaves it until you close Kurultay, and the next start opens the new version. A wrong or broken download never replaces anything. The server is asked without a sign-in first; when it wants one (HTTP 401/403, or a sign-in page instead of the file), the token in the `CONFLUENCE_TOKEN` environment variable (or `update.token`) is sent as `Authorization: Bearer` – a Confluence personal access token – and then with the Jira user name (or `update.user`) as user name and token. The folder of the exe has to be writable. Kurultay.json looks like this (`node scripts/update-manifest.mjs Kurultay.exe` writes it):

```json
{"version": "0.3.12", "exe": "Kurultay.exe", "sha256": "<SHA-256 of the exe>", "size": 97508046, "notes": "- what changed", "published": "2026-12-10T09:00:00Z"}
```

`exe` is relative to Kurultay.json's address (or a full URL); the AppImage and the command line are not updated this way – the app only says that a new version is there.

## Never frozen

Kurultay itself (the agents, git, the Jira and GitLab work) runs in a process of its own; the window only shows it, so it stays responsive during long steps. `KURULTAY_IN_PROCESS=1` runs it in the window's process as before.

## Skills

Global skills (every project) and the skills of one project: write, switch off, load always, keywords, delete, import a folder. A new agent session gets the *always* ones in full and the others by name and description with their file. Skills a repository carries itself (`.agents/skills`, `.claude/skills`…) are shown read-only – the agent finds those by itself.

## Settings

, each with a test: the model server and the models (*Quick test* – every model once: answers, first token, speed, tool calls, context – and *Full probe*, the capability profile the gateway works with), **Agents** (which agent works in sessions, on Jira issues and in reviews, the Jira model, what is asked before, skill folders and MCP servers; each agent with *Check* – started, the handshake, stopped – and **Agent Core**: the agent's own settings, from its pinned version – the ones Kurultay decides are not listed (one line says how many, its explanation why) – and *What it starts with* – its files, options and environment), Jira (server, sign-in, the query, comment permission, transition) and GitLab (server, token scope and expiry, repository access, git over HTTPS with git's whole error and its likely cause, target branch, submodules) – the repository and target branch on the GitLab tab are for this test only, the Jira work takes them from each issue, the token is used for the work too; Jira and GitLab have a mark each in the sidebar (Jira's follows its last test or, when newer, the last read of the issues); every setting of `settings.json` – on the tab it belongs to (model requests on Models, Jira timings on Jira, the pipeline on GitLab, everything else on General with a search box), each with an explanation of what it does, which values it takes, its default and where it is kept – shown when the pointer is on the setting's name; a dark and a light theme.

## Building it

Build it yourself: `npm run build`, then in `desktop/`: `npm ci` and `npm run dist` (`node scripts/build.mjs --dir` for an unpacked folder). `npm test` in `desktop/` drives every screen and button of the real window against mock models and a fake Jira/GitLab (on Linux without a display: `xvfb-run -a npm test`).
