# Jira → merge request

Issues **assigned to you** whose **description mentions `@kurultay`** (optionally with the repository: `@kurultay{repo:https://gitlab.company.local/team/app.git}`, which the command line reads; the desktop app asks for it in a window) are done by Kurultay and come back as a GitLab merge request; the merge request link is written under the issue as a comment. Works with Jira Server / Data Center (REST API v2, e.g. 8.x and later) and Jira Cloud, and with GitLab over HTTPS.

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

## Branch, commit and merge request names

With `jira.describeBranch: true` a model (the helper model when there is one) reads the issue before its first run and names the work: a Conventional Commits type and a few simple English words. The branch is the prefix, the issue key and the words – `feature/ABC-12-show-threat-id-column`; the commit and the merge request are titled `feat: show threat id column` (no scope), with the issue's own summary and link in the body and `Refs: ABC-12` at its end. The name is kept: follow-ups go on on the same branch, and issues worked on before keep their `prefix + key` branch. Without it – as it comes –, or without an answer from a model, the branch is `prefix + key` and the title `feat: <summary>` (`fix` when the summary speaks of a bug).

A follow-up's commit is named by what was asked for: the first line of the note, the comment or the new lines of the description, with the type of the issue's other commits (`feat: shorten the title`). What was asked beside the issue stands in the commit's body (`Follow-up: …`) and in the text of a merge request that is opened for it (*Also asked*, as code: an `@name` in it notifies nobody); one that is open already keeps its title and its text.

The agent may commit on the branch itself; its commits stay in the merge request. A header that is not Conventional Commits is renamed – the agent's words kept, the issue key moved to the body (`ABC-12: discount applied` → `fix: discount applied` … `Refs: ABC-12`). What the agent leaves uncommitted, Kurultay commits.

| Command | What it does |
|---|---|
| `kurultay jira` | Looks once: every waiting issue is done one after another |
| `kurultay jira --watch` | Looks again every `intervalMinutes` (log: `~/.kurultay/jira.log`) |
| `kurultay jira startup` | Starts `kurultay jira --watch` when you log in (Windows: a `.cmd` in the Startup folder; Linux: an autostart entry); `--remove` takes it out |
| `kurultay jira --dry-run` | Only lists the issues it would do and the repository of each |
| `kurultay jira --issue ABC-12` | Only this issue (also when it was done before) |
| `kurultay jira --agent qwen` | The agent of the Jira work for this run: `opencode`, `qwen`, `claude` (default: `agents.jira`) |

## On screen

`kurultay jira` shows every issue under a heading of its own – the key and the summary – with labelled lines (repository, branch, project folder, skills, build/test commands) and the agent's steps; `~/.kurultay/jira.log` has the same lines in plain text, each with the issue key.

## What happens per issue

1. **Find.** The built-in query is `assignee = currentUser() AND description ~ "kurultay" AND statusCategory != Done`; only issues whose description really contains `@kurultay` are taken.
2. **Repository and target branch.** In the desktop app both are chosen in the window of *Run* and *Queue*, for every issue, and the description is not read for them ([desktop.md](desktop.md#jira-issues)). On the command line they are written with the mention in the description – `@kurultay{repo:<url>,target_branch:dev}` (written as it comes: spaces after the commas or none, `,` `;` or new lines between them, `:` or `=`, values and keys in straight or curly quotes or JSON-like `{"repo": "…", "target_branch": "dev"}`, `<…>`, `{{…}}` or a pasted Jira link `[…|https://…]`, `( … )` instead of `{ … }`; the target branch also as `target-branch`, `Target Branch`, `targetBranch`, `target`, `branch`, with or without `origin/`) – or the repository as a line `repo: <url>`; else `jira.repos` by project key, else `gitlab.repo`. A target branch the server does not have stops the issue with that message. With every issue naming its repository, `gitlab.repo` is not needed at all; an issue without one gets a comment saying how to name it. The setting is not part of the task text. It is cloned once into `~/.kurultay/jira-work/<repo>` and fetched later. Submodules are checked out in every issue's work tree at the commits its branch wants (recursively, with the same credentials – submodules on the same server need nothing more); one that cannot be fetched is reported and the work goes on without it. Changes the agent makes inside a submodule are not committed (they belong to the submodule's own repository) and are reported. Every issue gets a **work tree of its own** next to it (`~/.kurultay/jira-work/<repo>.issues/ABC-12`, a git worktree – the clone's objects are shared): its changes, session and todo list stay there while other issues are worked on. Skills and rules come from the repository's project folder `~/.kurultay/projects/<group_project>/`.
3. **Branch.** `gitlab.branchPrefix` + the issue key (`kurultay/ABC-12` by default, `feature/ABC-12` with `"feature/"`; a `{key}` in the prefix marks where the key goes, e.g. `"feature/{key}-ai"`). With `jira.describeBranch: true` a model names the work from the issue before the first run, and its words end the name – see [Branch, commit and merge request names](#branch-commit-and-merge-request-names); the name is kept for follow-ups. A new issue starts from the target branch (in the app the one chosen in the window; on the command line `target_branch` of the issue, else `gitlab.targetBranch`, else the repository's default branch); an issue whose branch is already on the server goes on from there, unless it was merged: the next work begins new then, and takes its place. A prefix git would refuse is reported at start.
4. **Work.** The bundled agent (`agents.jira`) works on the summary and description of the issue, on [the files attached to it](desktop.md#files-attached-to-a-jira-issue) and on the comments that mention `@kurultay`, in the issue's work tree, on the model kept for the Jira work. Nobody answers questions here: commands and edits in the work tree are allowed, anything else is refused, and the agent is told to decide with a sensible assumption and say what it assumed. Meanwhile Kurultay reads the issue again every `pollSeconds` (30 s): see [Changing the request](#changing-the-request).
5. **Merge request.** Commit (`feat: show threat id column`, the issue's summary, link and `Refs: ABC-12` in the body; the agent's own commits are kept), push and a merge request with the same title from the branch to the target branch – through the API with `gitlab.token`, otherwise with GitLab push options (git access is enough). When the branch has one that is open, that one is updated instead, whatever branch it goes into (of several, the one into the target branch). A failing build or test still opens the merge request; its description and the comment say `FAILED`.
6. **Comment** (and, with `jira.transition`, the issue is moved, e.g. to `"In Review"`).
7. **Pipeline** (with `gitlab.token`). Nothing waits for it: every later look at Jira (every `intervalMinutes`; the app: when the list is read, and every 5 minutes) asks GitLab how the merge request's pipeline ended. Passed → a comment. Failed → the failed jobs' logs are read: a failure of the environment (runner, timeout, a dependency or server that cannot be reached, disk, credentials) or a job that fails on the target branch's last pipeline too is not the change's – it is reported, the code is not touched. A failure of the change gets a fix round on the same branch with the log excerpt as its request – on the command line at once; in the app the issue waits with that word in its row, and its next *Run* is the fix round (work done in Manual is not followed there: its pipeline is yours); the merge request is updated and its new pipeline followed the same way. After `pipelineFixRounds` rounds (2) – or after `pipelineWaitMinutes` (120) without an end – it is left to a person with a comment.
8. **Comments on the merge request** (with `gitlab.token`, Manual and Auto alike). Nothing is done with them by itself. When the Jira list is read (Refresh, or when it is older than a minute), each open merge request Kurultay opened is read once: the comments not answered yet are counted – a badge on the issue's row and beside the merge request in Review (a thread or a plain comment whose newest note is a person's; not a thread resolved before Kurultay took part in it). In Review the merge request says which issue it is for, and **Fix with AI** does its comments there, as on every merge request ([desktop.md](desktop.md#fix-with-ai-the-comments-on-a-merge-request)): in a work tree of its branch, with the issue's description at hand – weigh, *Do it* or *Skip*, commit, *Push and answer*. The commits name the issue (`Refs: ABC-12`). The issue's own conversation and its work tree are not touched; they take in what was pushed when the issue is worked on again or its next Push goes. The threads are left for the reviewer to resolve. A reply after Kurultay's answer counts the thread again. A merged or closed merge request is no longer read (`gitlab.followMrComments: false` turns the count off).

| Outcome | Comment under the issue |
|---|---|
| Merge request opened / updated | The merge request link, branch → target branch, build/test result (`passed`, `FAILED`, `not run`), status and changed files |
| Comments of the merge request answered (Fix with AI) | No Jira comment – the answers are on the threads |
| Finish (a Manual issue in the app) | Where the work is: the merge request, or the branch its commits are on – with the files of its own commits, not of what others did there meanwhile. Nothing when the merge request got nothing new |
| The merge request's pipeline ended | Passed; or failed for reasons outside the change (which); or still failing after the fix rounds, with the log excerpt |
| No change produced | That Kurultay worked on it without a change, and that editing the description or an `@kurultay` comment hands it over again |
| No model answers for `maxWaitMinutes` | That the issue is paused, the work so far is kept and goes on later (written once per pause) |
| No repository for the project | Which settings name a repository |
| Error (clone, push, merge request, models) | The error message, with passwords and tokens masked |

An issue is done once; `"comment": false` turns the comments off. Kurultay's own comments never count as requests.

## Changing the request

There are two ways to change or add to the request, both while Kurultay is working and after the merge request:

- **A comment that mentions `@kurultay`** – e.g. `@kurultay also reject negative values`. Recommended: the description stays the definition of the issue, and the comments show what was asked when.
- **Editing the description.** Kurultay takes the lines that are new or changed and the ones that are gone, not the whole text again.

| When | What Kurultay does |
|---|---|
| While it works on the issue | Kurultay sees the change (a file attached meanwhile, too) within `pollSeconds` (30 s). When the agent's run ends, the change is one more run on top of the work so far (up to three), before the commit |
| After the merge request | The issue is taken again on the next look. The work goes on **on the same branch, on top of the earlier commits** (no force push): the agent is told the earlier work is on the branch and only the new request is to be done. A new commit, the merge request is updated, and the comment lists what was done on request |
| Somebody else pushed to the branch | Before a run, their commits are taken in first. While the agent works, nothing is pushed and the issue fails with a message that says so; the next run takes their commits in and goes on from the finished work. When both changed the same lines, the message names the files and nothing is changed: merge them by hand and commit, then run the issue again. A commit of somebody else that the agent took off the branch stays on the server: the issue fails and names it – ask for a commit that takes it back (`git revert`) |
| A merge, rebase or cherry-pick is open in your folder | Nothing is merged over it and nothing of it is taken back: the issue fails and names the folder; finish it there, then run the issue again |

## When no model answers

An Auto issue goes on with another model by itself – after an error, or 10 minutes without an answer; a Manual one asks you (see [Resilience](../README.md#resilience)). When none answers, Kurultay does not give up: it keeps trying – after a few seconds at first, then at most every `retryMinutes` (5) – for `maxWaitMinutes` (120). Then it writes under the issue that the work is paused, goes on with the next issue, and takes this one again on the next look; in watch mode the assigned issues keep coming round this way.

Paused work goes on **from where it stopped**: the issue's work tree keeps what the agent did, and the next run starts on top of it. The same holds when Kurultay or the PC is stopped in the middle of an issue.

## Settings

| `jira.` | Default | Meaning |
|---|---|---|
| `url` | *required* | `https://jira.company.local` or `https://company.atlassian.net` |
| `token` | – | Server / Data Center: personal access token (sent as Bearer). Cloud: API token, with the e-mail address as `username` |
| `username`, `password` | – | User name and password instead of a token |
| `mention` | `@kurultay` | The word in the description that hands an issue to Kurultay; in a comment it asks for more |
| `jql` | assigned to you, mention, not done | Replaces the built-in query |
| `intervalMinutes` | `5` | Minutes between two looks of `kurultay jira --watch` (command line; the app does not look for work by itself) |
| `pollSeconds` | `30` | Seconds between two looks at the issue being worked on (a changed description or a new `@kurultay` comment reaches the running work) |
| `maxWaitMinutes` | `120` | When no model answers: minutes to keep trying before the issue is paused (comment, next issue, again on a later look) |
| `retryMinutes` | `5` | Longest pause between two tries while no model answers |
| `repos` | – | Project key → repository URL, `"*"` for any other project |
| `comment` | `true` | Write the result as a comment |
| `describeBranch` | `false` | Let a model name the work before the first run: the end of the branch name and the Conventional Commits title of the commit and the merge request |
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
| `followMrComments` | `true` | Count the comments not answered on the merge requests Kurultay opened (needs `token`, scope `api`) – the badge and Fix with AI in the app; nothing is done with them by itself |

## Notes

- **Mention as plain text:** typing `@` in a Jira description opens the user picker. When a user named "kurultay" exists and is picked, Jira stores `[~kurultay]` instead of `@kurultay` and the issue is not taken – close the picker with Esc so the text stays plain (or set another `mention`).
- **Attached files:** the agent gets all of them, pictures too when the model sees. The command keeps none: they are deleted when it ends, with the agent's record of the conversation. A Jira Server before 8.17 gives files only to a user name and password, not to a personal access token – the log says so.
- **Build and tests:** the agent runs them itself and says how they went; the commands it is told come from `verify`, a build skill, the CI pipeline or the build system (see [`agents`](configuration.md#agents--who-does-the-work)).
- **Passwords and tokens:** use `${ENV_VAR}` as above (`setx JIRA_TOKEN "…"` on Windows). Git gets them from an inline credential helper – never written to disk or into the remote URL – and they are masked in messages and comments.
- **Company certificates:** the portable package starts Node with `--use-system-ca`, so certificates in the Windows (or system) store are trusted for Jira, GitLab and the model servers. With your own Node.js start it the same way (`node --use-system-ca bin\kurultay.js …`, Node 22.15 or later); `kurultay jira startup` keeps the flag in the start-up entry. Otherwise set `NODE_EXTRA_CA_CERTS=C:\path\company-ca.pem`. Git uses its own setting (`git config --global http.sslCAInfo …`).
- **First try:** `kurultay jira --dry-run` (lists, changes nothing), `kurultay jira --issue ABC-12`, then `kurultay jira startup` – or the *Jira* place of the desktop app.
