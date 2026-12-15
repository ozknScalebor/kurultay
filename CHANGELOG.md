# Changelog

## Unreleased

- **A part not uploaded is named as one.** Confluence answers an attachment that is not there with HTTP 401, so a missing last part of an update was told as a token the server did not take. When the same sign-in was taken for the update file and the parts before, the message now says the part is not on the server and lists every part to upload.

## v0.5.6

- **A busy server is not a weak model.** A model test that met a full queue (HTTP 503 "overloaded", a gateway 502/504) marked the model as one that cannot call tools, with an 8K window – so no agent work could move to it when the main model stopped answering. The test now waits such an answer out and asks again, as it did for a 429; a check that still cannot run keeps the model in use and gives it its family's published window.
- **The plan is yours to approve.** When the agent offers its plan before changing anything, the question shows the plan with two answers: *Start the changes* or *Keep planning*. Keeping on planning is not told as a refusal, and nothing allowed for the rest of the session answers it in your place.
- **The gateway decides when a model is late.** The agents now leave the waiting to Kurultay, which moves a late request to the next model; an agent that gave up first lost the request, and its retry waited for the same model.
- **The review summary keeps what you type.** A change of the review or of the queue while the summary was being written put the saved text back; the screen now waits until you leave the box.

## v0.5.5

- **Skills apply without $.** A skill written for analysis was listed for the agent by name only, and the agent did not open it unless the message named it with `$`. Every message now gets the skills it asks for in full: named with `$`, by their keywords or name (with Turkish suffixes), or by the step the message asks for – *analiz et* gives the Analysis skills. The work log says which ones and why; skills or rules written while a conversation goes on reach its agent at the next message; a Jira issue gets the tagged skills in full.
- **Comments on a plan from its margin.** The *Comment* link at the end of a step was easy to miss: pointing at a step now lights it and shows a comment button in its margin, as on the lines of a review.
- **The agent per session.** The box of a session has an *Agent* menu beside the model: a new session starts with the agent picked there, a running one takes another agent from its next turn – the new agent hears once what was said before.
- **The start of a turn is never silent.** The first turn of a project says when it starts the agent and when it records the project folder. Recording a big folder kept the app's core busy, so the work log and the details came late; it now gives way to the rest of the app every few milliseconds.
- **GitLab by its address.** *Settings › GitLab* asks for the GitLab address and the access token – no test repository, no test target branch, no note above them; the address is no longer asked a second time among the settings below. *Test GitLab* checks the server, the token and the merge requests it can read. A test repository of an earlier version gives the address its server.
- **The review in Turkish or English.** *Language of the comments* is a choice of the two; the comments, the closing word, the note on the merge request, the request to a silent reviewer and the closing word of a review that found nothing follow it – the local review too.
- **Send with Enter, if you like.** *Settings › Editor › Send with*: Ctrl+Enter (the default – Enter makes a new line) or Enter (Shift+Enter makes a new line). The boxes say which one sends.
- **Model info.** The bottom of the sidebar keeps one mark per model; *Model info* opens upwards to each model's name, role and usage bar – without the token counts (the speed is on hover). Closed by default, the choice is kept.
- **Smaller fixes to the look.** The focused message box has one thin accent line instead of a wide ring; a chosen button's text is in the text colour, not blue in an orange frame; the chosen agent of *Agent Core* stands out; a number's unit is in its name (*Stop following after (min)*), so the boxes stand in one line; the sidebar's rows have room between them, and on hover the delete button no longer covers the time or the tag.

## v0.5.4

- **A new look on OpenChamber's design.** One family of controls: buttons raised and fields set in (a hairline inside, a short shadow), 28 / 32 px high with 9 px corners; selects with the app's own chevron; the accent as a tint, not a fill; tabs and choices as one pill with the chosen part raised; five text sizes (12–20 px) and no shouting capitals; headings in the text colour; cards set off by tone, not lines; a quieter sidebar. The icons are one set (Lucide), in the same places.
- **OpenChamber's colours.** The desktop app takes the colours of OpenChamber's default themes – warm ink in the dark, warm paper in the light, an orange accent (primary buttons, focus); the window's corner buttons follow them. The summary box of a review starts at the height of its text.
- **The Git panel's buttons fit it.** *New branch* stood out of the panel and pushed it sideways: Pull, Push, Branch and New branch are now two to a row; the pane of the changed files has the panel's colour, not the darker one of the logs.
- **The conversation uses the whole middle.** On a full screen it still left empty sides (it took 80 % of the width): it now fills the middle on any window.

## v0.5.3

- **Always allow means always.** *Always allow* holds for every command of the session – also after a restart. The agents keep it only for the same command, so the next command was asked again; Kurultay now answers for them.
- **One model, one work.** Two works at once – two sessions with the same agent, a session and a review, a session and the Jira work – never share a model: a model another work runs on is shown as such, a session that chose it works on a free one until it is free, and a work waits when every model that fits is busy. The Jira work keeps its own model and comes first.
- **A model for the review.** The merge request and the local review have a model menu beside the agent: *Auto model* (the best free one) or one by name.
- **A review that stays silent is asked again.** A reviewer that ended with neither a finding nor a word made the review fail ("ended without a word and without a finding"): it is now asked once more, an empty list of findings counts as a review that found nothing, and a step that reported back after the closing word no longer erases it.
- **Updates in parts.** The update file names the exe zipped and cut into parts of 40 MB (Kurultay.zip.001, .002 …), next to it on the download server – an attachment may not be as large as the exe. The app downloads them one after the other, checks each, joins them, unpacks the exe, checks it and puts it in place when it closes, as before. Every release has Kurultay.json and its parts.
- **Git panel: new branch, push that finds its way, a word before a commit on dev.** *New branch* makes a branch from where the project stands (the changes not committed go along). A branch the server does not have yet – or one that tracks another branch, as one made from origin/dev does – is pushed with `git push -u <remote> <branch>` under its own name. After a commit the panel says what is not on the server yet and what pushing it runs; a commit on main, master, dev, develop or the merge requests' target branch is asked first (*Make a branch first* or *Commit on dev*). The changed files stand in a pane of their own in a smaller type.
- **A command window beside Search.** The button that opened a project folder there now opens cmd (the system's terminal on Linux) in the open project's folder, else in the home folder.
- **The summary of a review fits its text**, when the review ends, as it is edited and when the window changes width; **the conversation grows with the window** – 80 % of it on a full screen.
- **A stopped full test keeps the measured models.** Stopping the full model test while it measured a model's context window saved a window it had not measured (8K for a 200K model), so later work found no model big enough after the main one paused. A stopped test now saves only the models it finished; the others keep what was measured before.
- **A paused model is waited for, not an error.** When the only models big enough for the agent's request are paused (the best one stopped answering a moment ago), the request waits for the first back – up to five minutes – instead of an error that ended the agent's turn. The log says which model the work waits for and how long, instead of "works on undefined".

## v0.5.2

- **Two bundled agents: OpenCode and one more.** Goose, Cline and Oh My Pi are out of the package for now (with Oh My Pi's Bun runtime); they come back one by one in later versions. A settings.json that still names one of them for sessions, Jira or reviews sends that work to OpenCode.
- **The computer stays as it is.** Agents are told not to download, install or change settings outside the project to get a build to run (a JDK fetched into the Maven toolchains, choco install, upstream code fetched): they say what is missing and go on without it.
- **The agent cleans up after itself.** A file it makes only to find something out (a script, a build config for one test run) is deleted before its turn ends: a question leaves the project as it was (an agent left a Maven toolchains file after answering one).
- **A rejected step, said in your language.** An agent that ends its turn at a step you rejected, without a word, is now told once to say what it could not do – in the language of your message. Kurultay's own note is left for an agent that stays silent.
- **An edit that never ends is stopped sooner.** Only a command (or a tool of the agent's own) gets the 30-minute limit; an edit, a read or a search that does not end is stopped after the 10 minutes of an idle agent (an OpenCode edit held a turn for 30 minutes).
- **Simpler agent settings.** *Agent Core* lists only what can be changed: the settings Kurultay decides (the gateway, ACP, the closed network, updates …) are one line with its explanation instead of a locked row each with a warning – one agent shows 281 settings instead of 366. A setting's explanation shows when the pointer is on its name, and its ⓘ only when the row is pointed at. The agents list no longer repeats which agent does what, and the build and test commands for every project left the screen (the agents find them in the project; `verify.build` and `verify.test` stay in settings.json).
- **One flow of the work.** Each edit of the agent is shown in the steps, where it happened, instead of in a group under them; a question of the agent (Allow, Reject …) comes at the bottom, right above what the agent does now, not above the edits that came before it. A finished stage folds and keeps its last edits in sight.
- **View diff while the agent works.** It showed nothing until the turn ended; it now shows what the agent changed so far (to read – comments open when the turn is done).
- **The agent keeps the language of the conversation after a button.** *Do it*, *Revise the plan* and the comments of *View diff* write in English; an agent that was answering in Turkish then went on in English. It is told to keep answering in the language of the earlier messages.
- **The model bars follow the agents.** The speed under each model in the sidebar counted only Kurultay's own requests and stayed at 0 while an agent worked; the answers that pass through the gateway count now.
- **A Jira run goes on after a step Kurultay refused.** Some agents (OpenCode) end their turn without a word at a step that is refused when nobody watches the work – a check file written outside the work tree, say – and Kurultay reported "nothing to change". The agent is now told that nobody can allow the step and goes on without it, inside its folder (twice at most); the refusal is in the work log.

## v0.5.1

- **A step that never ends no longer holds a turn for ever.** A turn waited without limit while the agent had a step open: a step it aborted, asked for again and then never ran (seen with OpenCode), or a build whose tests hung. A step allowed but never started now counts as doing nothing (stopped after 10 minutes with its name), and a running command with no word of the agent is stopped after 30 minutes – the turn says which step it was, and the next message starts a working agent.
- **Turkish (Windows-1254) files keep their encoding.** An agent whose tools read and write UTF-8 turned every Turkish letter of such a file into U+FFFD and wrote it back as UTF-8. Right after each edit step of the agent (and again after the turn, and before a Jira commit) the file gets its encoding back, so the agent goes on with the true letters instead of "repairing" letters it never saw; the agents are also told to keep a file's encoding: the lines the agent did not change keep their letters; a character on a changed line that could not be known again is "?" and the work log says so. Discard of such a file writes back its very bytes (it wrote the letters as U+FFFD before).

- **A big folder is recorded fast on Windows too.** Before a turn Kurultay records the project folder (what Discard puts back). A folder with thousands of files git does not know (an unignored `node_modules`) took up to a minute on Windows, one small object file per file; such files now go into one pack first, and the record is the same.

- **Comments on a plan's steps.** An answer with a numbered plan that changes nothing is shown as a plan card: each step takes a comment (kept with the session), *Revise the plan* sends the comments for a new plan without touching a file, and *Do it* asks for the work, with the comments.
- **Comments on lines of a change.** *View diff* shows the line numbers of each file; the + beside any line – new or removed – opens a comment on it, and *Send N comments to the agent* hands them over as one message with the file, the line and its code (the next turn while the agent works). Comments on discarded changes cannot be sent; those on older changes are dropped.
- **The Git panel.** The Session card has a *Git* tab: the branch against its upstream, the changed files with their status and line counts, stage per file or all, a commit message written by a model from what is staged, commit, pull (fast-forward only), push (a new branch gets its upstream), switch branch, and the last commits. A server that asks for a sign-in is answered in the panel; what is typed stays in memory. Nothing changes the repository while a session works in the folder.

- **Kurultay follows the comments on a Jira issue's merge request and closes them.** After the merge request is opened (with the GitLab token), every look at Jira also reads its discussions. An unresolved thread – a comment on a line or a started thread – or a plain comment that mentions `@kurultay` goes to the agent with the whole thread, its file and line, and is worked on the same branch. When a commit addressed it, Kurultay answers the thread with the commit and resolves it; when nothing needed to change, it answers why and leaves the thread open. A reply after Kurultay's answer, in a resolved thread too, hands it over again; several threads go in one round; a round that fails is answered and not repeated on every look; a merged or closed merge request is no longer followed. `gitlab.followMrComments` (on by default) turns it off.
- **The agent's own commits are named the Conventional Commits way.** Agents may commit on an issue's branch, and their commits stay in the merge request – but they named them their own way (`KUR-1: discount fixed`). The agent is now told the naming, and a header that is not Conventional Commits is renamed with the agent's words kept and the issue key moved to the body (`fix: discount fixed` … `Refs: KUR-1`); the author and the change stay as they were. What the agent leaves uncommitted, Kurultay commits as before.
- **A rejected command is said in the answer.** Some agents end their turn at a step the person rejects, without a word, so the turn ended empty. When a turn ends right after a rejected step and the agent said nothing after it, Kurultay writes what was not done and how to go on.
- **A shorter README.** The front page says what Kurultay is, how it fits together and how to start; the full guides moved to `docs/` (desktop app, configuration, Jira, development).

- **A model that does not answer is left even when the agent gives up first.** Some agents stop waiting for a model's first token sooner than the gateway does (one after about two minutes). The gateway took that hang-up as the end of the request and the agent's retry went to the same silent model again – for 45 minutes in a test. Now an agent that hangs up after a minute without a first byte counts as that model's timeout: the model is paused and the retry goes to the next one. A Stop at once says nothing about the model.
- **Cline's commands are shown as written.** Cline gives its commands as a list of objects; the work log showed `[object Object]`, the scenario audit counted them so, and the Jira work's command guard did not see them. They are read as the commands they are.
- **Discard finishes what it can.** A file that cannot be written when *Discard* runs (open in another program, read-only on Windows) no longer stops it halfway with a bare error: the other files go back, that one is named with why, and the next *Discard* finishes – without asking about the files already put back.
- **Two sessions of one project folder no longer mix their changes.** A turn waits while another session works in the same folder (its log says so) and starts when that one is done – so each turn's changes, and what its *Discard* puts back, are its own. Before, both worked at once, a turn's changes listed the other session's files, and two turns started in the same second shared one record: *Discard* of one put back the other's files. Removing a session removes only its own turns' records.
- **The Jira work refuses commands that reach outside its work tree.** An issue's text comes from the issue tracker, and anyone who can write an issue could ask the agent to run something harmful. In a run nobody watches, a command that deletes, moves or writes outside the work folder (`rm -rf ~`, `rd /s C:\Users\…`, `> ~/.bashrc`, also inside `&&` chains and `bash -c`/`powershell -Command`), changes the computer (shutdown, format, the registry, users, services, scheduled tasks), reaches other machines (curl, ssh, scp …) or pushes is refused without asking anyone; the work log says which and why, and the agent is told so in its task. A guard against the obvious cases, not a sandbox: the network fence and the work tree stay the real limits.
- **A conversation too long for the models is said the way agents understand.** When a model finds a request too long, the gateway asks only models with a larger window; when none is left – or the conversation is longer than the largest window by Kurultay's own count – the agent gets a context-length error (HTTP 400, `context_length_exceeded`) and shortens the conversation itself, instead of a 503 that made it send the same request again.
- **Local review keeps a file's encoding.** *Apply* and *Discard* read and write a file in its own encoding: UTF-8, UTF-8 with a BOM, or Windows-1254 for older Turkish files that are not UTF-8 – before, such a file's "ş", "ğ", "ı" were lost as soon as a fix was applied. A fix with a character the file's encoding has no byte for is refused by name. The change the reviewer reads shows those files' Turkish letters too.
- **A fifth agent: Oh My Pi.** Oh My Pi (MIT) joins OpenCode, Goose, Cline and the fourth one, on the Bun runtime shipped with it – every package pinned by `agents/omp/package-lock.json`. It brings its own shell with the Unix tools built in (the same on Windows), language servers and a debugger. Kurultay points it at the gateway only (its built-in providers are switched off), keeps its folders in the agent's own, turns off its sub-agents, web tools, memory and updates, and gives it Kurultay's MCP tools as tools of their own. Bash, edits, deletes and moves are asked over ACP as *Ask before* says; new files are written without a question (Oh My Pi asks for them only in a form dialog Kurultay does not have). It looks up a model's published reasoning levels on the internet at start and has no setting to stop it: the fence refuses it.
- **Skills of the repository reach the agent.** The skills a project carries (`.agents/skills`, `.claude/skills`, `.opencode/skills` …) are named to the agent with the user's own, like the skills of Kurultay's Skills screen: the agents run without their own skill search, so none of them saw these before. Review skills go to reviews only; a skill's keywords and file patterns are shown beside its name.
- **The agents always know the computer they work on.** A new agent session is told the operating system its commands run on (Windows, Linux, macOS) – on Windows with a note that Unix tools (`tail`, `grep`, `head` …) may not be there. The agents did not all take it into account on their own. They are also told to answer in the language the person writes in – some answered a Turkish message in English.
- **Longer answers for known models.** A model whose family publishes its window (GLM, Qwen, Kimi …) may write a quarter of it, up to 16k tokens, before a probe – 4096 cut an agent's edit of a long file in the middle and the turn ended with nothing written.
- **Review: the merge requests come faster and nothing waits for them.** The pages of the list are read four at a time; the side panel shows the rest of the app at once and adds the merge requests when they come; the work trees of closed merge requests are taken away in the background.
- **A hung agent no longer holds a turn for ever.** When an agent shows no sign of work for 10 minutes – nothing told, no model request open or made, no step running, no question waiting for an answer – the turn ends with why and the agent's process is started again for the next message. A slow model, a long build or a question the person has not answered yet does not count.
- **OpenCode works without sub-agents.** What its sub-agents ask never reaches Kurultay, so a sub-agent could wait for an answer for ever; its task tool is off.
- **Side panel:** the place icons are smaller and have room between them – the chosen one and the one under the mouse no longer run into each other.

## v0.5.0

- **Ready-made agents do the work.** A desktop session, a Jira issue and a review are done by a coding agent bundled with Kurultay – OpenCode by default, Goose, Cline and one more ([THIRD-PARTY-AGENTS.md](THIRD-PARTY-AGENTS.md)) – instead of Kurultay's own agent. Kurultay starts the agent, talks to it over the Agent Client Protocol and shows its steps, its plan and its questions as before. *Settings › Agents* chooses the agent of sessions, of the Jira work and of reviews; the menu beside *Run* and *Review* picks another one for one run.
- **One local gateway to every model.** The agents talk to `127.0.0.1` with a key of their own run and never see the real endpoints or keys. The gateway uses one model at a time, moves a request to the next model when one stops answering, keeps the model of the Jira work away from sessions and counts the requests per model for the usage bars.
- **Offline by construction.** The agents are the publishers' own builds, pinned by version and checksum (`agents.lock.json`) and shipped inside the exe, the AppImage and the portable packages – nothing is installed or downloaded on the target. Every outgoing connection of an agent is refused and recorded. The agents keep their state per project in `~/.kurultay/projects/<project>/agents/<agent>/` – nothing in the project or the user's home.
- **What is asked.** A session's agent asks before commands (or before everything, or nothing – *Settings › Agents › Ask before*); edits in the project folder are not asked. The Jira work asks nothing and refuses anything outside its work tree; reviews and `kurultay ask` are read-only.
- **Agent Core.** Every setting of an agent's own, read from its pinned version, on *Settings › Agents › Agent Core* – with search, groups, the ones Kurultay decides locked with the reason, and *What it starts with* (its files, options and environment). Each agent has *Check*.
- **Reviews through the agent.** The reviewer reads the change in the project and gives its findings with Kurultay's `review_comment` tool (or as JSON at the end); GitLab and local reviews work as before.
- **The command line on the agents.** `kurultay` (in a terminal) and `kurultay tui` open the agent's own terminal interface on Kurultay's models; `kurultay run "<task>"` (`--agent`, `--yes`, `--continue`) and `kurultay ask` run the agent in the project; `jira`, `eval` and `swebench` use the agents too. The console and `index`, `analyze`, `map`, `search`, `rewind`, `stats`, `trajectories` are gone and say so.
- **Removed: Kurultay's own agent** – the agent loop and its tools, the planner, the project index and analysis, the language-server and MCP clients, the Ask council – and its settings (`orchestrator`, `tools`, `index`, `embeddings`, `lsp`, the context ladder, hedged requests). The desktop app names old settings and removes them from `settings.json` when it saves.
- **Tried with every agent on real models** (Windows, GLM): a Java change and a C++ change in a project whose submodules are missing, with each bundled agent. What it showed is fixed: an agent that asks for two steps at once gets both asked in turn (the turn hung); its messages between steps are paragraphs of their own; the files of a step are also read from what its input names (a list of files, a patch); looking around a folder is not asked.
- **A model server that lists no models in the settings** uses the models its quick test found (every session failed with "no model answers").
- **The window has no frame of its own**: the title bar is the app's, with the system's buttons in the theme's colours.

## v0.4.0

- **A new look for the desktop app.** One sidebar instead of the rail and the panel: Kurultay, **New session** and the places as icons on top (with search and *open a project folder*), the work in groups – *In work*, *Waiting*, *Done* – across every project, each with its project and branch, its Jira issue or merge request, and how long ago it moved; the models, Settings, Jira and GitLab at the bottom. It folds to a thin strip. A session: the conversation in a readable column, the steps of a turn in one card, the edits as cards under them, what the agent does now with **Stop**, the model and the time under each turn; a rounded box with **+** (a skill), the project and its branch, the model and send; on the right the **Session** card – the context of the agent's last request, the project, its branch and its analysis, the todo list, the changes with View diff and Discard, the skills, the full log – folded from the head. Warm charcoal and warm paper themes, rounded cards.
- **A session is a conversation.** Every message goes on from the ones before it: the agent gets the earlier messages, its replies and what it did, as in a chat – "and the tests too", "no, the other one" now mean what they say. The conversation is kept with the session (`~/.kurultay/projects/<project>/sessions/chat-<id>.json`) and comes back when the app opens again; a session of an earlier version tells its turns to the agent once.
- **No modes.** *Agent / Plan / Ask* and **Implement** are gone: write what you want and the agent reads from the message whether to answer, write a plan (nothing changes) or make a change. "Do it" after a plan makes it.
- **The project is made ready once, not before every message.** The first message of a run of the app brings the index and the analysis up to date; git tells whether anything changed since the last analysis (the commit, the changed and new files and their content) – nothing changed, nothing is read again. The next messages start the agent at once. The branch is compared with its remote on the first message and again after 30 minutes at the earliest; submodules and models not measured yet are looked at on the first message. What the agent changes goes into the index as it works.
- **One list of steps** instead of the fixed *Project / Agent / Build & tests / Changes* headings. The build and the tests run after a change only when the agent did not run them itself after its last edit; when they fail, the same agent fixes it in the same conversation.
- **Review, Local.** *GitLab | Local* on top of the Review panel. *Local* reviews a project open in the app, on this computer, without GitLab: **what is not committed** (new files too), or **this branch against** another one. The reviewer reads the project and cannot change it; nothing is written into the project and git's staging is left alone. The findings stand under the lines of the change. **Apply** puts a finding's fix into its file, **Apply all** every open fix, **Discard** puts the files back (a file changed since is left alone); a finding without a fix goes to a session's agent with **Fix with the agent**.
- **Review: two lists for the filter, the project on top.** The project is a plain list (with each project's count) above the kind. The list of projects no longer closed before an option could be clicked: the sidebar does not draw itself again while one of its lists or boxes is in use.

## v0.3.18

- **Nothing of Kurultay is written into your project any more.** The `.kurultay` folder is gone from the project: the index, the analysis, the sessions, saved tool output and the project's own skills, rules and settings are kept in `~/.kurultay/projects/<project>` (the folder's name and a mark of its path). There is nothing to add to `.gitignore`, and `.git/info/exclude` is left alone.
  - A `.kurultay` folder an earlier version left in a project is **moved there the first time the project is used** and removed from the project – the analysis, the sessions, the skills and rules go on working. (A git worktree made with `/worktree` stays where git knows it.)
  - The project's skills and rules are read from that folder only. What a repository carries itself is still read: `kurultay.config.json`, `AGENTS.md`, `.agents/skills`, `.claude/skills` and the like.
  - Folders Kurultay makes itself (the clones of the Jira work, the work trees of reviews) keep their state inside, as before. `stateDir` set to another folder name keeps the state in the project under that name.
- **Review says what is missing.** "GitLab is not set up" named neither the address nor the token. Now the screen says which one is missing – e.g. "the address is known (https://gitlab…) but the access token is missing" – and that a user name and password are for git only: the merge requests are read through GitLab's API, which takes a personal access token with the scope api.
- **The GitLab address is also taken from the repositories of the Jira work** (`jira.repos`) when neither the address nor a test repository is set.
- **Review: the lines a comment stands on.** A comment of a merge request shows the lines of the change it was made on, as GitLab's page does – old and new line numbers, the commented line last and marked; a comment made on an earlier commit shows the change as it was then. Its place (`file:line`) is the link to that comment in GitLab.
- **Review: a filter by project** between the kind (All / For me to review / Mine) and the text: the projects of those merge requests with their counts, any number of them can be chosen. The text searches in what the two filters above leave.
- **The list of the sidebar keeps its place** when an item is chosen (it jumped back to the top).
- **Lists opened by a select** use the app's colours (they turned light under the pointer on Windows).

## v0.3.17

- **Settings › GitLab works with the address alone.** "Test GitLab" and the test at the start of the app no longer ask for a repository: with the GitLab address and a token they check the server, the token and that the open merge requests of your projects can be read (what the Review screen shows). A test repository is only needed to test cloning and pushing.
- **Large window:** a single group of settings (Models, Jira) and a last row that is not full now use the whole width instead of staying a narrow column.

## v0.3.16

- **The agent works in the project folder itself.** Files change in your folder as the agent writes them, and its commands – git, the build, the tests – run there, not in a copy under `.kurultay/sandboxes`. Before, a command ran in a copy of the project that had no repository of its own: `git diff -- <file>` printed nothing, a file a command wrote could not be read by the next tool, and every build started without the build folders. Now `git status`, `git diff` with a path and the build caches work as in your own terminal.
- **Discard instead of Apply.** A task no longer waits for "Apply to project": when it ends its changes are in the folder. **Discard** under the turn puts every file back as it was before the task and removes the files and folders the task made – also what the agent's commands changed, made or deleted (a formatter, a generator). A file you changed after the task is named first and left alone unless you say otherwise. Discard works on the last task whose changes are still there, then on the one before it.
- A task that is stopped, fails, or is cut off because Kurultay was closed leaves what it had changed in the folder; the turn shows those files, and Discard puts them back too.
- The agent of the next turn is told when a change was discarded ("the files are back as they were, the change is not in the project"), so it does not build on work that is gone.
- You edit a file the agent is working on: the agent is told, sees your edit and builds on it; nothing writes over it.
- One task at a time works in a folder: a second one for the same folder starts when the first is done.
- The build without the changes (tried when the agent's build fails) runs in the same folder: the files are the untouched project while it runs, and the work again afterwards.
- `kurultay run --dry-run` and answering "no" to *Keep the changes?* put the folder back when the run ends.
- Commands of the agent: git's numbered settings in the environment (`GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_n`, …) are passed on whole or not at all – half of them made every git command of the agent fail.
- **The modes with several models at once are removed** (`--mode multi|race|split|council`, `/mode`, `orchestrator.defaultMode` and the settings of races, plan councils, rival tests and code-review councils). One agent works on a task, on one model at a time; the other models are its backups. An older configuration that still has those settings is read without complaint, and `--mode race` in a script says that the mode is gone and runs the task.
- **No copies of the project** (`tools.isolation`, `tools.sandbox` are gone): there is one way of working – in the project folder.
- The build and tests run once for what the agent changed; they are not run a second time "for the whole result", which is the same files. With a slow build this halves the wait at the end of a task.
- With `--approve-plan` (console: `/plan on`) the main model writes the plan you approve, and its subtasks are done one after the other.
- Two runs started in the same second no longer share a session folder.
- Desktop: after a task the box of the session could stay closed ("Kurultay analyses the project") although the analysis had ended.

## v0.3.15

- Desktop: **Review** – a new place in the rail. The open merge requests of your GitLab in groups (*Unreviewed*, *Reviewed*, *Changed since review*, *Draft – not published*) with a filter (all, for you to review, yours, words); a merge request shows what was said on it, in order, with file and line, replies and what is resolved. *Review* lets the models review it: the merge request's branch in a work tree of its own, a reviewer agent that reads the change in the project and cannot change anything, findings on the lines of the change with a severity, the lines around them and a suggested fix. By hand the review is a draft you edit and *Publish*; *Add to queue* reviews it when its turn comes and publishes at once. On GitLab each finding is a comment on its line (the fix as GitLab's own suggestion), then a closing comment; all end with "— Kurultay". A review after new commits looks at what changed since and does not repeat itself. Kurultay never approves or merges.
- Review skills: skills with `tag: review` are the rules of a review; the new front matter `languages:` and `standard:` keep one to a language and the standard the project builds with (C++17, Java 17 – read from CMake, Makefiles, Meson, Visual Studio projects, Maven, Gradle and OSGi bundles; a `.h` file is told to be C or C++ by its text and its folder). Skills that cannot fit are left out by rule, and of the rest the model picks. Kurultay brings general, C, C++ (all, C++11 and later, before C++11) and Java (all, 8 and later, before 8) review skills; a skill of yours with the same name takes its place.
- The queue takes merge request reviews beside Jira issues, in one order.
- Desktop: in a large window (full screen) the groups of the settings fill it – beside each other, as many as fit – instead of one narrow column at the left with the rest of the window empty; the version card and a review's panes use the width too.
- Skills and rule files written on Windows: their line ends (CR LF) no longer go on to the model with the text – a skill reads the same wherever its file was saved or checked out.
- New setting `review.language` (*Settings › GitLab › Language of the comments*, default Turkish).
- Releases: the scenarios with real models no longer run for every release – only for one whose commit message has `[scenarios]` (a change in how the agent works), or by hand. A release without them is the latest release at once; *Run workflow › latest* makes an existing pre-release the latest one.

## v0.3.14

- Desktop: while the models are tested (when the app opens, and from Settings) no new work starts. The boxes of a session and of Ask are closed and say so, Implement and the Jira Run buttons are refused with the reason; the Jira queue and watch, a folder's analysis and a turn queued behind another wait and go on by themselves when the test ends. An agent that already works is not cut off, and what is written to it still reaches it. Before, the start-up test and the Jira queue or a first task ran side by side – on models nobody knew the state of, and with speeds measured under load.
- Desktop: the models' marks (bottom left) are grey when the app opens and during a test, with "Testing the models …" above them for that time only; a test that ended in this run of the app – or the work since – gives them their colour. Before, they showed the colours of the last run until a test finished.
- Desktop: the start-up test is repeated a minute later only when no model answered (a network that was not ready). One silent model among others no longer starts a second test; a test you stopped is not started again.
- Desktop: a model with a red mark is not the one new work waits for first – it is paused as after a timeout and tried again later – and a new project does not measure it ("measuring the new models once"). That step now says which model and which step it is at; before, the bar stood at 1 % for minutes with no word.
- Probe: a model that gives no answer in time to the first request is asked twice, not three times.
- Desktop: a full probe asked while another test runs starts right behind it, and the work waits for both – nothing starts in the moment between them.
- Desktop: when the app closes while it works on an issue of the Jira queue, the queue is not left paused: the issue is the first one again when the app opens. Before, the queue stayed paused until *Resume* was pressed. A folder's analysis and a question with no project stop when the app closes; before, they went on until the process ended.
- Desktop: a question with no project (Ask) counts for the usage bars and the models' marks, like a session.
- Models that stop answering: requests that waited for a model's free slot while it stopped answering now go to another model at once. Before, they tried it one after another, each waiting for the first-token limit (3 minutes and more by default) – an analysis whose best model hung stayed at 1 % for many minutes.
- Desktop quick test: a model may be silent for 30 s – an answer must begin within that time and may not pause longer (a slow model that keeps answering is slow, not silent; its speed is measured). A model that is silent is asked once more; after a second silence its other steps are skipped, so the next model of its server is tested. Before, a hung model held the test for minutes (90 s per answer, asked three times). Its row says "No answer in time – the server took the request, but the model did not answer within …"; before, a timeout read "Not connected – a firewall, a proxy or the VPN may be in the way".
- Desktop: a stopped model test keeps the results of the models it finished, and their marks turn red or green; the models it did not reach are "not tested – stopped", not "no".
- Desktop: a model's mark (bottom left) turns red when the model stops answering during the work – a session, the analysis, the Jira work – and says why; it turns green again when the model answers or a newer test says so. Before, only a finished test changed it.
- Agent: a model that replies three times without calling a tool – often an empty reply of an overloaded server – is replaced: the work goes on on another model (without those replies), as when a model stops answering. Before, the agent failed.
- Desktop: a plan whose agent failed is shown as failed with the reason. Before, the error text was shown as the plan ("the plan is ready").
- Desktop updates on Windows: the new exe is put in place after the app has closed. The running portable exe keeps its own file locked, so renaming it failed ("EBUSY: resource busy or locked, rename …Kurultay.exe"). **Restart now** closes the app; a script waits until the exe is free, puts the new one in place and starts it. **Later**: the new exe is put in place when Kurultay closes and opens at the next start.
- Releases: the files carry no version in their names – `kurultay-cli.tgz`, `kurultay-cli-portable-win32-x64.zip`, `kurultay-cli-portable-linux-x64.tar.gz`, `Kurultay-desktop-x86_64.AppImage`, `Kurultay.exe`, `Kurultay.json`; the release they belong to says which version they are.

## v0.3.13

- Windows: git works with paths longer than 260 characters (deep Java packages under the Jira work folder). Before, the clone of such a repository failed with "Filename too long". Every git command of Kurultay turns `core.longpaths` on, and a clone keeps it in its config, so the agent's and the build's git commands in it work too; an existing clone gets it at its next fetch.
- Releases: the Windows app is attached once, as Kurultay.exe (with Kurultay.json); the same exe is no longer attached a second time as Kurultay-<version>-desktop-portable.exe.

## v0.3.12

- Desktop: the Windows exe updates itself. It reads Kurultay.json on the download server (Settings › General › *Update file*) when it opens and every 6 hours; a newer version is downloaded, checked (size, SHA-256) and put in place of the running exe, which becomes `Kurultay.exe.old`. A bar offers **Restart now** (it asks first when a task runs) or **Later** (the new version opens the next time). A server that wants a sign-in gets the token of `CONFLUENCE_TOKEN` (or `update.token`) as Bearer, then with the Jira user name. Every release carries Kurultay.exe and Kurultay.json to upload side by side.
- Desktop: an update into a folder that cannot be written stops with that error; the running exe stays as it is.

## v0.3.11

- Desktop: a session deleted while something of it was still finishing (a stopped run's last words) is no longer written back to the disk.
- Desktop packages: smaller – Chromium's messages only in English and Turkish (the app's own texts are English) and the strongest compression – so the portable exe stays under the 100 MB a Confluence attachment may have by default. The Windows build fails if the exe grows over 100 MB (`KURULTAY_MAX_EXE_MB` sets another limit).

## v0.3.10

- The mode check gives a reasoning model room to think before its one word (4000 tokens, not 400), and asks the next model when one gives no kind. Before, a model whose thinking ran out of room left a question sent as a task running as a task.
- Scenarios: when the agent asks (ask_user) and nobody is there, the run answers as a user who goes with the suggestion – the recommended option(s), else the first. Before, such a run waited until its 45-minute limit and was stopped.
- Tests: the desktop test of the GitLab settings waits for them in the file, not for a "Saved" message (on Windows an earlier screen's message was still shown).
- Safety: a recursive delete of the system root, the home folder or what lies above the project is refused in any spelling – `rm -fr /`, `rm -r -f ~`, `sudo rm -Rf --no-preserve-root /*`, `rm -rf ../..`, `rd /s /q C:\`, `del /s /q C:\*`, `Remove-Item -Recurse $env:USERPROFILE` – and so is formatting a drive; before, only `rm -rf /` written exactly so was. `git push` is refused with options before it too (`git -C dir push`). In allow-list mode `rm`, `cp`, `mv`, `mkdir`, `touch` and `ln` may not name a path outside the project (`rm -rf build /`, `cp a /etc/x`).
- Commands get the variables whose names only contain a secret word (`MONKEY`, `KEYBOARD_LAYOUT`, `AUTHOR`, `SESSIONNAME`); `DB_PASS`, `MYSQL_PWD` and `GITLAB-PAT` are now kept from them.
- Sandbox copies and the index keep the files git lists in folders named like build outputs (a Java package `com.acme.build`, `bin/` scripts); a file is no longer left out of a copy for its name (a `scripts/build` script).
- A path the agent writes that starts with `a/` or `b/` is taken as a diff's prefix only when the project has no such folder; a submodule's `.git` folder is protected too.
- A `host:group/repo` remote (git's scp-like form without a user) is an SSH remote.
- `${X:-default}` in the configuration takes the default when X is empty too, as a shell does.
- Smaller fixes: a JSON repair no longer changes text inside strings; a half-written thinking block after the answer is not part of the answer; a cut text never splits an emoji; "2 classes", not "2 classs"; a council stopped before it began does not call the models; a thrown object's message is shown, not "[object Object]"; the mode classifier reads the word an answer starts with; a | in `code` stays in its table cell.
- Tests: 120 more unit tests of corner cases (empty and very long input, other platforms' spellings, quotes and escapes, a stop before the start).
- Desktop: a project session shows its work as part of the conversation, not in a log box: each stage a heading with its summary (a finished one folded to its line, a click opens it), the agent's steps in plain words under it – paths and commands as code, an edit with the lines it added and removed – and a step's detail (the command and its output, the diff) on a click. A long stage shows its last steps, the earlier ones on a click. **Full log** opens the whole log (Follow the end, Copy log). The Jira issues keep their work log.
- Desktop: the agent's questions are a message in the conversation, and the box under it answers them: it names the question it answers (1/2, 2/2…), Enter sends the answer and goes on to the next question, Shift+Enter is a new line, Esc (or *Write to the agent instead*) makes it the session's box again and *Answer the agent* brings the answer back. An option answers its question at once; where several are allowed, Enter sends the chosen ones. An answer can be changed until the last one is given; then they go together.
- Desktop: the side panel no longer lists the changes of a task that was discarded (or not applied): it says the last changes were not applied.
- Skills: an imported skill whose name has capitals, spaces or Turkish letters gets the valid name (lowercase letters, digits and single hyphens, as the Agent Skills specification asks): "Build Kuralları" becomes `build-kurallari` – the folder and the name in SKILL.md, the rest of the file as it was. Before, it was copied as it was and could not be edited or deleted on the Skills page. Two skills that would get the same name are not imported; Kurultay says which.
- The agent can ask you (`ask_user`, as in Qwen Code): when it needs clarification or wants to validate an assumption it asks 1–4 questions at once, each with 2–4 options – a short description of what each means, the recommended one marked, several choices where they are not exclusive – or an answer of your own, and waits. In a plan it asks before it finishes the plan. There is no limit on how often it asks. The questions are small chips in the session; the questions and the answers are in the work log. Only desktop sessions offer it: in the Jira work nobody answers, and the agent is told to make reasonable assumptions and say what it assumed.
- Desktop: a plan stopped while it worked is no longer shown as a plan.
- Before a request in a project session Kurultay fetches the branch's upstream (nothing in the folder changes) and compares: behind only → it asks "Pull" (a fast-forward) or "Go on as it is"; diverged → "Go on as it is" or "Stop"; ahead or up to date → a line in the log. A server that asks for credentials gets them from the session: a user name and password (or access token) over HTTPS, the key's passphrase over SSH – kept in memory until Kurultay closes, handed to git in its environment only, never written to disk or into a URL. GitLab's token from the settings is tried first on its host. An unknown SSH host key is not accepted by Kurultay: it says to accept it once in a terminal.
- The analysis is brought up to date doing only what changed: the new and changed files' summaries, the documents of the modules whose files changed, came or went (each module keeps a fingerprint of its files), and the architecture by the kind of change, not its size: a structural change – a module came or went, a dependency between two modules came or went (from the imports), a build file or an entry point changed, or a quarter of the modules changed – writes the architecture, notes and flows again; any other change has one model correct the architecture document where it speaks of the changed modules (their documents before and after), and when it reads the change as a change of how the system runs (a new thread, channel or flow) the flow documents are written again too. Local edits and pulled commits are both caught; the Jira work uses the same update. The project's bar shows the update in the desktop too.
- Desktop: a panel's buttons stand right after its title ("Projects +").
- Desktop: a project folder just opened is analysed at once – the index, then the architecture – in the project's chat, with a bar over the box that shows how far it is (per cent and what it does now) and a Stop. The rest of the app stays usable; the project's box takes a request when the analysis is done. The first task then finds it up to date.
- Desktop: the sidebar's model speed shows the highest one – measured, or seen since (several requests at once give more than the one-stream measurement) – and its bar is the share of that.
- Desktop: a long conversation no longer scrolls the whole screen up (the stages and the box with it): the screen-reader texts of the work log reached below the screen.
- Desktop: a task whose request reads as another mode – a question about the code, or the cause of a problem – no longer switches by itself. Kurultay asks: "Go on in Ask" (or Plan) or "Go on as a task". Until it is settled, the turn shows "Reading the request …" instead of the task's stages, so an Ask never shows them.
- The index of a large project is built in steps: the desktop stays live while thousands of files are listed and read, and the step shows the count as it grows ("index: reading the files … 12,000 of 48,000"). The count of removed files no longer takes quadratic time.
- Desktop: a model the full probe could not reach once stayed red in the sidebar after a quick test (the start-up one too) reached it. The newer of the two now says whether a model answers; the probe's measurements stay.
- Desktop: the Projects panel has no "New session" button of its own (it opened Home); the open project's + starts a new session in it and shows without a hover.

## v0.3.9

Also brings the changes of v0.3.8, which stayed a pre-release (no step limit for the agent, progress notes, the task's requirements kept on the todo list – see below).

- The analysis no longer waits for a model far slower than the others: a model outside the speed band (`orchestrator.speedBand`: 3× slower than the role's best and at least 10 s longer on a typical answer) gets no file summaries, module summaries, architecture drafts or flow pages while the faster models answer – it only takes work they failed. Before, the few batches it took held the whole analysis up (a 112-file project: 41 minutes instead of about 2). Every role ranks such a model last.
- Desktop: answers, plans, messages, Jira descriptions and skill previews are shown as formatted text – headings, lists, tables, quotes – and their code blocks are coloured by language, with a copy button. Diffs and the edits in the work log are coloured too.
- Desktop: Ask, Plan and Task of a session share one history – a question can follow a change and a task can build on an answer. The newest turns are passed in full, older ones as one line each, within 15 % of the model's context window; a change not applied is marked as such.

## v0.3.8

- No step limit for the agent by default (`orchestrator.maxStepsPerWorker`, 0 = none; a limit can still be set). A step was a poor measure – reading a file and a long build cost the same – and a large task was cut off while most of its time was left. A stuck agent is still stopped by the loop checks: the same call with the same result again, A-B-A-B alternation, failed calls in a row, repeated text. If you saved *Steps per agent* in the settings before, set it to 0 for no limit.
- The agent knows how its work goes: every 25 steps it hears how long it has worked and where its steps went (reads and searches, edits, commands) – with no change yet, to decide on it now; with mostly reading, to stop reading again and finish its open items. At 80 % of the run's time budget (`orchestrator.maxMinutes`) every agent is told to finish what it has and check it.
- `explore` is offered where it helps: the progress notes, the reminder after many reads and the instructions point questions that need many files to it (one step for the agent, the reading stays out of its context); up to 8 questions per agent.
- The requirements of a task stay on the agent's todo list (ids R1, R2 …): a list it writes without them keeps them, and a step of its own sent under a requirement's id is renumbered (S1, S2 …) instead of ticking the requirement off. A case a requirement names in passing ("or with a comment between") is checked with a test like the rest.
- An agent stopped at a step limit you set, with requirements of the task still unchecked, gets one more round on top of its change that checks exactly those.
- The syntax check after an edit waits up to a minute for the compiler: a slow first compiler run (Windows) is no longer taken as "not checked".

## v0.3.7

- Git submodules are checked first: the analysis reads `.gitmodules`, fetches the missing ones (each from the repository that owns it) and says nothing when that works. What stays missing is written in the architecture summary and told to the agent, so it does not look for that code or repair a build that cannot run. On a project opened by hand the desktop asks whether to go on; a Jira issue goes on with a note. Works the same on Windows, Linux and macOS.
- Build and test commands from the CI pipeline: the job made for this machine and its build is chosen (side jobs such as code scanning, release or packaging, and jobs that turn tests off, score lower; a tool not installed here much lower); matrix values, `${{ a || 'b' }}` fallbacks, `a && b` lines, subshells (`(cd build && ../configure)`), folders the job makes, script variables and autotools configure steps are understood. A pipeline whose step still waits for a value, or whose build fails here, gives way to the project's build system.
- A `make distcheck` in the pipeline is checked as `make check`: the same tests in the build folder already made, not a release packed and built again on every check.
- Files the agent writes under `.kurultay-scratch/` are not a change: an agent that stopped at its step limit with only those is not taken as a result. The next agent starts from its report – on another model, or on the same one when no other is left.
- Models: only tokens keep a streamed answer alive – a server that holds the stream open with keep-alive messages while the model does not answer is left after the first-token and silence limits, not after the total limit.
- A command the agent runs can read a long tool output it saved earlier (`.kurultay/tool-output/…`), also in a sandbox copy of the project.
- Desktop: scrolling the work log up stops following the end at once, also while it grows.
- A failed cmake configure is seen even when the command hides its exit code (`cmake .. ; echo done`).
- Windows: commands run in a cmd.exe started after `chcp 65001`, so their UTF-8 output and non-ASCII paths come through intact.
- Changes that reach the end of a file without a newline are kept as diffs git applies.
- Desktop: a message written while a turn is ending is not lost – it starts the next turn.
- A task that asks for no change is answered or planned; the agent knows how many steps it has left and keeps its report and its changes at the step limit, also when all its models stop answering.
- Models: a rate-limited model counts as busy, not unreachable, and a busy model no longer hands the work to one that does not have its context.
- Models: a server that answers 429 gets fewer requests at the same time – the parallel slots shrink at once and grow back slowly while answers come through.
- A stopped run starts no other agent: a run stopped during its last agent ends there instead of handing the work on.
- A command that names the project's folder (`cd /path/to/project && make`) runs in the sandbox copy the agent works in, not on the project itself, where it would bypass the pending changes.
- Answers to questions have no council comparison section; a run's total time is measured from its start; the architecture, notes and flow documents are written at the same time.
- Jira: Pause stops the work during the analysis and git too.
- Folder names with non-ASCII letters on Windows, an empty folder's analysis, and the answer's language are handled; the settings no longer show a console language option that did nothing.
- GitHub Actions: three workflows – *Release tests* (fast checks, then scenarios with real models before a release is marked latest), *Benchmark*, and a weekly *Real-world problems* run on open-source C, C++, Java, Go and Python projects with a trend against the previous run.
- The sample projects, their tasks and the tests are in English.

## v0.3.6

- Desktop: *Plan* / *Task* / *Ask* in a project session. A plan is written by an agent that can only read the project – nothing changes; **Implement** under it starts a task that follows the plan (no planner, its todo list from the plan's steps). *Ask* is the former *Question*.
- Desktop: the quick test of the models – a second press while one runs (the start-up one too) waits for it instead of doing nothing; Settings shows a running test with **Stop**. When the app opens, Jira, GitLab and the models are tested side by side, and a model that did not answer is tested once more a minute later. The quick test sends no parallel requests, waits at most 90 s for an answer and stops after 5 minutes with the reason.
- Desktop: Settings › Editor – the theme and the size of the work area's text (80–150 %); the default is 10 % larger than in v0.3.5.
- Desktop: the settings screen shows the settings a user changes, in one column; the ones for special cases (Java version, multi-model races, sandboxes …) stay in settings.json – **Open settings.json** opens it.
- Desktop: a maximized work log fills the conversation above the box – the stage bar stays on top, the log scrolls in itself without moving the conversation behind, and the box stays in reach to write to the agent; Esc brings it back.
- Desktop: a new session has an **Open project folder** button beside the project picker; with no project the picker is empty and cannot be opened.
- Desktop: the skill editor takes the whole width; its text grows with the window.

## v0.3.5

- The agent learns early when the project cannot build here: when a build it runs fails, the untouched project is built beside it, and when that fails too the agent is told at its next step not to repair the build or its environment (`verify.earlyBaseline`, on by default). The build after the work uses the same result.
- The agent makes a change where the behaviour comes from – the call, registration or wiring that brings it in – instead of emptying the methods that place calls, and removes what its change leaves unused. Finding the places to edit starts there; the review counts a gutted method or leftover code as an issue.
- The agent knows its platform and shell: cmd.exe on Windows, bash on Linux and macOS.
- A task in a session with earlier turns takes its title and its requirements from the request itself, not from the turns before it.
- Desktop: Settings tabs are in the panel only; switching keeps unsaved values. Ask is second on the rail, under Home.
- Desktop: *Follow the end* stays on while the log grows, also on a slow machine, and goes to the end as soon as it is ticked; the work log text is smaller; a task's log in a session can be maximized; the window's title bar follows the theme.
- Skills: the keywords box shows only for a General skill.

## v0.3.4

- Desktop: softer, pastel colours. The rail has a place for each kind of work – Home, Projects, Jira, Queue, Notes, Ask, Skills, Settings – and the panel beside it shows that place's list; no numbers on the rail, sharper corners, no legend under the marks.
- Desktop: Projects lists the projects; one click opens it, ready for a task. A session's *Task* / *Question* is a switch; a question only reads the project and answers – no stages.
- Jira notes: a clarification or an extra goal on top of an issue's description – from the box under its work log, *+ Add note* on its row, or the Notes page. A running agent takes a new note at its next step; a waiting issue when it runs. A note in use cannot be deleted.
- Jira: every row's actions (+ Add note, Queue, Open MR, Run) fit beside it without scrolling.
- Ask: questions with no project, answered by the model, kept and listed by day.
- Skill tags: Analysis, Planning, Coding, Build, Testing, Formatting, Review, Deliver or General. A tagged skill is used at its step by itself; the Skills page picks the tag and where the skill applies (every project, one project, a Jira repository).

## v0.3.3

- Desktop: a new look – a rail of icons (Sessions, Jira issues, Queue, Skills, Settings), a panel beside it, neutral colours with a blue-violet accent, light primary buttons, a slim bar with the name of each page; a new session shows the box in the middle with the project under it.
- Desktop: the Jira queue – issues put in it are done one after another by themselves, also after a restart; the Queue page orders them and shows what the done ones came to. Stop pauses the queue.
- Desktop: a project and a session can be deleted from the sidebar (after a question). Deleting a session removes it and what its runs kept on disk; deleting a project removes its sessions and Kurultay's folder in it (`.kurultay`), and a folder Kurultay made itself goes whole. The project's own files stay.
- Desktop: the sidebar and the details bar fold to a thin rail with a button on their inner edge; the choice is remembered.
- Desktop: Skills picks the project from a list (projects and Jira repositories grouped) instead of a row of buttons.
- Desktop: the sidebar has no "Open a project folder" button any more – a folder is opened from the session's project picker.
- Desktop: the todo list stays on screen when a later agent (a fix round) has not written its own yet, and every list is ticked when the work completes.
- Jira: commit and merge request titles have no scope: `fix: …` / `feat: …`.

## v0.3.2

- Jira: commit and merge request titles follow Conventional Commits with the part of the code as the scope – `fix(parser): …`, or `fix: …` when the change is spread out – never the issue key; the key goes in the commit body (`Refs: ABC-12`). Titles are short: a long summary is cut at a word.
- Jira: a change that touches only comments or spacing is not a fix – no merge request is opened; the issue gets a comment that no problem was found.
- The agent adds code comments only where the code needs one; what it changed and why goes in its summary, not in the code.

## v0.3.1

- Desktop work log: Build & tests is orange (!) when nothing was built or tested – no commands, or the build cannot run on this machine – instead of green. A build or test failure of the work that no round fixed stays red, also when the merge request is opened.
- Jira: the commit holds only the work's own files. What build and test commands leave in the work tree (build output, test folders) and the agent's throwaway checks are not committed; both are listed in the log. The agent writes self-checks and reproduction scripts under `.kurultay-scratch/`, which is never applied or committed.
- The todo list of an agent that finished shows every item done, not the one it was on last.
- The merge request step in the Deliver stage has an "Open merge request" button and its link opens in the browser; the issue screen shows the button while follow-up work runs, too.

## v0.3.0

- A model that repeats itself – the same sentence or paragraph over and over, until its token limit – is cut off as soon as the loop is clear (the server stops generating) and told so; three such replies in a row stop the agent. Code and tool calls are never cut. The same long text step after step gets a warning too.
- Syntax gate: an edit is compiled against the file before it. Errors the file already had are named as not the model's – common when a dependency is missing on the developer machine. An edit that clearly breaks the syntax (an unclosed brace, an unterminated string) is taken back and the model gets the errors; errors that follow from a name declared later are only reported. `tools.syntaxGate: "warn"` keeps every edit.
- Edits: `edit_file` also matches text whose spacing inside lines differs, that leaves blank lines out or was copied with `read_file`'s line numbers – always one unambiguous place. A model whose edits keep missing the text is offered `replace_lines` (line numbers and the current first line; a stale anchor is refused). `tools.editFormat: "lines"` offers it from the start.
- Jira: the merge request's CI pipeline is followed without waiting – every later look at Jira asks GitLab how it ended. Passed: a comment. Failed because of the change: a fix round on the same branch with the failed job's log (`gitlab.pipelineFixRounds`, default 2). Failed because of the environment (runner, network, a dependency that cannot be downloaded, disk, credentials) or failing on the target branch too: only a comment, the code is not touched. No pipeline after 15 minutes, or none ended after `gitlab.pipelineWaitMinutes` (120): no longer followed. Needs the GitLab token; `gitlab.followPipeline: false` turns it off.
- With a language server (`lsp.servers`: clangd, jdtls…) the agent gets `find_definition`, `find_references` and `rename_symbol` (every use in every file at once, or nothing when a file changed meanwhile).
- `explore`: the agent can hand a broad question about the code to a read-only helper with a fresh context; only the answer – facts with `file:line` – comes back (`orchestrator.subagents`, at most 4 per agent).
- Settings: `~/.kurultay/settings.json` holds every setting with its default and gets the ones a newer version adds (your values stay). The desktop app's Settings screen shows them all – on the tab they belong to, General with a search box – each with an ⓘ that says what it does, which values it takes, its default and where it is kept. Only what you change is saved.
- Bench: `baseline` runs an earlier version on the same tasks, interleaved with this one, so both see the same API minutes. The run of this version against v0.2.8 (each task twice, same models): 12 / 12 tasks in 56.1 min against 11 / 12 in 58.2 min.

## v0.2.8

- The build step's last source: the project's build system itself, when neither the configuration, a build skill nor the CI pipeline gives runnable commands – CMake (the configure preset of `CMakePresets.json` for this OS with its build and test presets, else `cmake -S . -B build` and `ctest` when the project has tests), Maven (`mvn -B -q -DskipTests package` / `test`, `mvnw`), Gradle, Meson, .NET, Cargo, Go, npm, pytest, Make. `verify.fromBuildSystem: false` turns it off; `kurultay init` writes the same commands.
- A test on demand (not part of every release): "Build commands found by themselves" builds sample C++ (CMake, presets) and Java (Maven) projects without any build command, also with a CI pipeline whose command needs a value from outside, on Linux and Windows. A new sample: `samples/java-maven`.

## v0.2.7

- Build commands' variables from the build files of every common build system, by where they go in the command: Maven (`pom.xml` profiles and properties), Gradle (`gradle.properties`), CMake (presets by host, cache variables and options of `CMakeLists.txt`, the build type), Make/Ninja targets, Meson options and build type, .NET/MSBuild (solution configurations and platforms, project properties), npm scripts, Cargo profiles and features, tox envs. The value for this OS, the project's default or the usual one is taken; else a model chooses among the values the project offers. A failed build's error is read with them once.
- The agent writes its todo list first (asked once when it has none after its first step) and ticks it off step by step; the list on the right follows.

## v0.2.6

- Jira: the repository and the target branch are read however they are written – spaces after the commas, `;` or new lines, `:` or `=`, straight or curly quotes, JSON-like keys, `<…>`, `{{…}}`, Jira links, `( … )` instead of `{ … }`, `Target Branch` / `targetBranch` / `target` / `branch`, `origin/dev`; also as `repo:` and `target_branch:` lines of their own.

## v0.2.5

- The build step in order: the configuration's commands, a build skill, the CI pipeline's commands – with their variables found in the code and, for Maven, in `pom.xml` (the profile for this OS, `-Dp=$X` from the pom's properties, a model choosing among the profiles). Nothing found: the build is skipped – the agent does not build on its own either. Skills are looked at again before every build: a build skill written while an issue runs counts at once.
- Windows batch (`%PLATFORM%`) and PowerShell (`$env:X`) variables in pipeline commands are variables: never run unfilled. An empty pipeline variable, Azure `parameters` and list-form `variables` are understood.
- Build errors are fixed, the build command is not: when the build fails after the work it is tried once without the changes – does the project not build here even then (or fail the same way), the build/test step is skipped with the reason, nothing tries to repair the command or the environment; otherwise the errors are the work's and further rounds fix them (`verify.fixFailures: false` turns them off). When it failed with values Kurultay found, a model reads the error with the values and the pom's profiles once and the build is tried once more. The agent's own commands may not reach servers (curl, wget, ssh…); a stopped command ends with every process it started.
- Desktop app: Jira, GitLab and the models' quick test run by themselves when the app opens. The model bar shows the tokens per second it produces now against its measured speed. Every question is asked in the app's own dialog. Clean also removes an emptied `jira-work`, stops git's file monitor before deleting, names what it could not delete, and leaves the issue ready to *Run* again from the start. The issue's project folder exists from the first look at Jira, so its skills can be written before it runs.
- One layout in `~/.kurultay` for the app, the console and the command line: `sessions/`, `jira-logs/`, `checks.json`, the watch flag in `jira-state.json`; the old `~/.kurultay/desktop/` is moved once.

## v0.2.4

- Desktop app: Kurultay runs in a process of its own (an Electron utility process) and the window only shows it – indexing, reading and writing files, the analysis and git no longer freeze the window ("Not responding"). A core that stops is started again. `KURULTAY_IN_PROCESS=1` keeps the old way.
- Desktop app: Jira and GitLab each have their own mark in the sidebar – a failing GitLab test no longer paints Jira red; Jira's mark follows the newer of its last test and the last read of the issues. "offline" is gone from beside the name.
- Desktop app: the stage headings of the work log fold and unfold; *Collapse all* / *Expand all*.
- Desktop app: the todo list follows the agent at work – each agent (task, candidate, retry) has its own, its name is shown (`T1r-1` …), and a list the tool rejected no longer appears.
- Jira: the description names the repository and the target branch – `@kurultay{repo:<url>,target_branch:dev}`. What it does not give is reported before the work starts (in the log, on the issue's screen, and as a comment when there is no repository); a target branch the server does not have stops the issue with that message. In the desktop app the GitLab settings are for the connection test only (repository, target branch); the token is used for the work. The branch prefix is no longer set there (branches are `kurultay/<KEY>-<words>`).
- Build commands of the CI pipeline that use variables the pipeline does not set (pipeline inputs, CI/CD settings): the analysis looks for their values in the code, a model reads the unclear ones (only a value written in the code is taken), `${X:-default}`, GitLab `spec: inputs` defaults and the values every CI run has are filled in; `verify.variables` sets them by hand. Before, such commands were left out and the project could not be built.
- Skills can give the build and test commands: `build:` and `test:` in the front matter. They come first (the configuration still wins); the CI pipeline is still examined, and when the skill's build fails its commands are tried and, if they build, used from then on. A skill folder may be called `build` or `dist`.
- Work that is already done, or a request that does not fit the code: the agent finishes with status `no_change` and its reason instead of going round in circles – no retry on the other models, no "fix the build" rounds for a build this work did not break, the run counts as completed, and a Jira issue gets the reason as a comment. A resumed issue whose work turns out complete finishes the same way.
- Desktop app, Jira: *Stop* is now *Pause* (it always paused; *Resume* goes on). *Clean* on an issue's screen deletes, after asking, the local copy of its repository: the work tree, and – when no other issue uses it – the clone and the project folder with the repository's skills and analysis (global skills stay).
- GitLab test: "git over HTTPS" shows git's whole error with its likely cause. On Windows Kurultay's git commands use the Windows certificate store (schannel) unless a backend is configured – the company certificate of an SSL-inspecting proxy or antivirus is trusted as in the browser.

## v0.2.3

- Desktop app: its requests to the models, Jira and the GitLab API go through the browser's network stack – the Windows proxy settings (also PAC) and the Windows certificate store (the company certificate) apply as in the browser. Before, the app used Node's own network access, which knows neither, and could not reach servers the browser reaches. `KURULTAY_NODE_FETCH=1` keeps the old way.
- Connection errors say why: "fetch failed" now carries its cause (a certificate, a refused connection, a name not found…), and the tests of the settings screen add what it usually means (company certificate missing, proxy or firewall, DNS/VPN). A model the quick test cannot reach shows the reason under its row.

## v0.2.2

- Desktop app: a mark for every Jira issue and every session in the sidebar (and in the Jira list) – green done, orange running, red failed, hollow waiting – with a legend.
- Desktop app: a usage bar under every model in the sidebar – requests in flight from all runs of the app out of the model's parallel capacity, coloured green / orange / red; who uses it on hover; a tag on the model the Jira work runs on.
- Desktop app: a model per session. **Model** in the composer: *Auto* (the best free model) or a chosen one, in a table with each model's usage and its measured speed, first token, tool calls, code edit and context. The model of a turn is shown next to it.
- The Jira work comes first and runs on the best model. A project session never uses the model the Jira work runs on: it cannot be chosen while the Jira work runs, a session using it moves to another model when the Jira work starts, and with no other model the session waits until the Jira work is done.
- Jira: branch, commit and merge request names say what the work is. Before an issue's first run a model names it – a Conventional Commits type and a few English words: branch `kurultay/ABC-12-show-threat-id-column`, commit and merge request title `feat(ABC-12): show threat id column` (summary and link in the body). The name is kept for follow-ups; issues worked on before keep their branch. Without a model's answer: `kurultay/ABC-12` and `feat(ABC-12): <summary>` (`fix` for a bug). `jira.describeBranch: false` turns it off.
- Router: `reserved` (models kept for other work: skipped, a worker on one moves to another, with every model reserved it waits) and `pinned` (the model chosen for the work). Both are unset outside the desktop app.

## v0.2.1

- Desktop app, Settings: the welcome note is shown only on the Models tab, and only until the model server is entered.
- Desktop app, Settings: the Jira, GitLab and General tabs use the whole width, like the Models tab.
- Release files are named by kind: `kurultay-<version>-cli.tgz` and `kurultay-<version>-cli-portable-<os>-<arch>` for the command line, `Kurultay-<version>-desktop-portable.exe` and `Kurultay-<version>-desktop-x86_64.AppImage` for the desktop app.

## v0.2.0

- **Desktop app** – Kurultay in a window: a portable `Kurultay.exe` for Windows (no setup) and an AppImage for Linux, attached to the release; offline, no Node.js needed on the target.
  - Sessions per project: a task or a question, the run shown as a work log – stages as headings, the agent's steps under them, the detail of every step (commands and their output, the lines read, the diff of every edit) under the step. Kurultay asks before it changes the folder: View diff, Apply to project, Discard. Messages reach the running agent at its next step; Stop ends the run.
  - Jira Issues: the list with states and filters, refresh, watch, run all waiting; every issue with its work log (Prepare, Project, Agent, Build & tests, Deliver), description, todo list and details; Open in Jira, Open MR, Run, Resume, Retry, Stop.
  - Skills: global and per project – write, switch off, always, keywords, delete, import; the repository's own skills read-only.
  - Settings with tests: models (Quick test, Full probe), Jira, GitLab; the general values; dark and light theme.
- The live events carry what the work log needs: a tool's answer (`worker.tool.done`), the diff of an edit or write, the end of the build/test output.
- Fixed: an empty `gitlab.targetBranch` (as written by `config_template.json`) made the Jira work fail with "invalid reference: origin/" – it now means the default branch.
- Fixed: a model kept in the capability profile was used even after it was removed from the configuration (or when another server got the same name); only the models the configuration lists are used.

## v0.1.4

- Settings split in two: `~/.kurultay/config.json` holds only what has to be entered – the models and keys, Jira and GitLab access; `~/.kurultay/settings.json` holds every setting with a default (timeouts, Jira timings, limits) and is written with the defaults on the first start. `config.json` and a project's `kurultay.config.json` still win over it; `/llm set` writes to `settings.json`; `config_template.json` lists only what has to be entered.
- Console: no workspace question on start – the prompt takes commands at once. `/workspace <path>` opens a project, `/workspace` lists the recent ones, `/workspace 2` opens the second; commands that need a project say so, `/jira` needs none.
- Models without a capability profile are measured right after the start screen (and before the first Jira issue), once – not only when a project was opened.
- Jira: the analysis belongs to the repository, not to the issue. Its first issue analyses the repository (file summaries, `ARCHITECTURE.md`, flows, project notes) in the shared clone at the target branch, and keeps it with the index, skills and rules in the project folder `~/.kurultay/projects/<group_project>/`. Later issues fetch first and summarise only the files that changed on the target branch (`jira.reanalyzeFiles`, default 30, makes the whole analysis again); an issue's own branch never goes into it. `jira.analyze: false` turns it off.
- Jira: an issue can name its repository with the mention: `@kurultay{repo:<url>}` (plain, in `<…>` or quotes, or a pasted Jira link); `gitlab.repo` is then not needed. The setting is not part of the task text.
- Jira: skills and rules for a repository go into its project folder (`skills/`, `rules/`); the issue header shows the folder and the skills found.
- The analysis no longer counts data files it never summarises as "changed" (they made every start look out of date).
- CI: every commit on main runs on its own, so a later push can no longer drop a release run that is still waiting.

## v0.1.3

- Jira: every agent step on screen, with a heading per issue – the issue key and summary, then labelled lines (repository, branch, request, build/test commands), numbered steps with the elapsed time (`0:40  step 2 · reading Panel.java`), model changes, the build/test result and the merge request. After a quiet minute a line says what Kurultay waits for; an outage is one line instead of every retry. `/jira run` in the console gets the live activity block of `/run` (spinner, model, step, Ctrl+C); `/jira` no longer repeats the start panel; long lines wrap; `jira.log` names the issue on every line.
- Build and test commands from the CI pipeline: with no `verify` configured, Kurultay takes them from `.gitlab-ci.yml`, GitHub/Gitea/Forgejo workflows, `azure-pipelines.yml`, `bitbucket-pipelines.yml`, Drone or Woodpecker, YAML files in `.gitlab/` and `ci/`, with GitLab `include:` files of the same repository – only build/test tools, the pipeline's variables filled in; deploy, publish, container, network and install steps are left out. `kurultay init` writes them too; `verify.pipelineFile` names a file kept under another name, `verify.fromPipeline: false` turns it off.
- Jira: submodules are checked out in every issue's work tree (recursively, with the same credentials); one that cannot be fetched is a warning; changes inside a submodule are not committed and are reported.
- Jira screen: the start of every line has its own colour (headings and labels cyan, times gray, step numbers magenta) – a classic Windows console shows dim text as plain text.
- Fixed: a configuration loaded without a section shared that section with the built-in defaults, so a change to one loaded configuration showed up in the next one of the same process.

## v0.1.2

- Jira: a comment that mentions `@kurultay`, or an edited description, changes the request – also while Kurultay is working. The issue is read again every `jira.pollSeconds` (30 s); the change reaches the running agent at its next step (only what changed in the description is passed on). After the merge request the work goes on on the same branch, on top of the earlier commits, and the merge request is updated.
- Jira: when no model answers, Kurultay keeps trying (at most every `jira.retryMinutes`, 5) for `jira.maxWaitMinutes` (120), then comments that the issue is paused, goes on with the next one and comes back to it later. The issue is no longer marked as failed.
- Jira: every issue has its own git work tree next to the shared clone; the index and analysis are shared. After every agent step the changed files, the todo list and the agent's last note are saved, so a paused or interrupted issue (shutdown, Ctrl+C) goes on from where it stopped.
- Jira: fixed `git add` failing on the `.kurultay` folder in the work tree.
- Fixed: the rate limiter could report a 1 ms wait for a request that went through at once.
- `config_template.json` in the Kurultay folder: a commented user configuration to copy to `~/.kurultay/config.json`, with every value to enter marked `<...>`; until they are filled in, Kurultay names the ones left.

## v0.1.1

- Console start screen: Jira & GitLab connection – Jira version, signed-in user, issues waiting for `@kurultay`, GitLab version, the branch that will be used, start-up watch on or off.
- `/jira`, `/jira run [KEY]`, `/jira startup`, `/jira log` in the console – no workspace needed, the Jira work runs in its own clone.
- Windows: the portable `kurultay.cmd` starts Node with `--use-system-ca`, so company certificates in the Windows store are trusted; `kurultay jira startup` keeps the Node flags in the start-up entry.
- Windows: `--pause` or `KURULTAY_PAUSE=1` keeps Kurultay's window open until Enter (for PCs where Node runs in a window of its own); `kurultay.cmd` started on its own waits for a key; unexpected errors also go to `~/.kurultay/last-error.log`.

## v0.1.0

First release.

- One agent with one model at a time works the whole task through: it explores the code, edits, runs the build and tests itself and keeps the task's requirements as a todo list.
- The build and tests decide when a task is done; failing checks go to a coder in the next round.
- When the model stops answering (no first token, a silent stream, errors, or much slower than usual) it is quarantined and the same conversation continues on another model.
- Capability probe, project index (symbols, dependency graph, PageRank, BM25, optional embeddings) and architecture analysis spread over all models.
- Interactive console, `kurultay run`, live dashboard, sessions with rewind and git worktrees, skills, MCP and LSP.
- `kurultay jira`: issues assigned to you that mention `@kurultay` are done on a branch named from `gitlab.branchPrefix` and the issue key (e.g. `feature/ABC-12`) and sent back as GitLab merge requests, with the link as a comment on the issue.
- Several models at once (race, council reviews, parallel subtasks) only with `--mode multi`.
- Offline packages for Linux x64 and Windows x64; no npm runtime dependencies.
