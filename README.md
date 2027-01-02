<div align="center">

# Kurultay

**Offline coding agents on your own LLMs – for closed networks.**

Bundled, ready-made coding agents work on your projects, Jira issues and merge requests (GitLab or Azure DevOps Server),
using every model you give them. When a model stops answering, you choose how to go on – and work nobody watches goes on with another one by itself.

[![Release tests](https://github.com/ozknScalebor/kurultay/actions/workflows/ci.yml/badge.svg)](https://github.com/ozknScalebor/kurultay/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/ozknScalebor/kurultay?include_prereleases)](https://github.com/ozknScalebor/kurultay/releases)
![Platforms](https://img.shields.io/badge/platforms-Windows%20%7C%20Linux-informational)
![License](https://img.shields.io/badge/license-MIT-green)

</div>

---

## Why Kurultay

| | |
|---|---|
| **Works offline** | Everything ships in one package: the app, the agents and their runtimes. Nothing is downloaded on the target machine, and every outgoing connection of an agent is refused. |
| **Uses all your models** | Point it at OpenAI-compatible endpoints (vLLM, llama.cpp, Ollama, LM Studio, TGI, LiteLLM …). Each model is measured once; the best one works, the others take over when it hangs or fails. |
| **Ready-made agents** | The work is done by proven coding agents – OpenCode by default, and one more – at pinned versions ([THIRD-PARTY-AGENTS.md](THIRD-PARTY-AGENTS.md)). The Claude Code on your computer works, too, [with your models](docs/configuration.md#claude-code). |
| **Jira → merge request** | The issues assigned to you are listed. Run asks where the work is done – an open project on your computer (in a work tree of its own, so the folder stays yours), or a repository and branch of the git server – and how: **Auto** (the agent does it by itself) or **Manual** (you work on it with the agent in a conversation, then commit and create the merge request). Notes you add reach the working agent at once. The work becomes a branch, a Conventional Commits commit and a GitLab merge request or an Azure DevOps pull request. Kurultay follows its pipeline (or build) and counts the comments that wait on it. |
| **Reviews** | GitLab merge requests, Azure DevOps pull requests and uncommitted local changes are reviewed line by line by an agent that cannot change anything. |
| **Nothing in your project** | Kurultay and the agents keep their state in `~/.kurultay/`. Every turn can be discarded file by file. |

> *A kurultay is the assembly where decisions were taken together in the Turkic-Mongol tradition. Here the members are your LLMs: one speaks at a time, and another steps in when it falls silent.*

## How it fits together

```mermaid
flowchart LR
  subgraph IN["You"]
    direction TB
    S["Desktop session"]
    J["Jira issue"]
    R["Merge request review"]
  end
  subgraph K["Kurultay"]
    A["Coding agent<br/>(OpenCode, Claude Code, …)"]
    G["Local gateway<br/>127.0.0.1"]
  end
  subgraph M["Your LLM servers"]
    M1["Model 1"]
    M2["Model 2"]
    M3["Model 3"]
  end
  IN --> A
  A -- "OpenAI API" --> G
  G --> M1
  G -. "on failure" .-> M2
  G -.-> M3
  A -. "internet" .-> X["Refused by the fence"]
```

1. **You give the work.** A message in a desktop session, a Jira issue, or a merge request to review.
2. **An agent does it.** Kurultay starts the chosen agent in the project folder, over the Agent Client Protocol (ACP), and shows its steps, plan and questions.
3. **The gateway picks the model.** The agent only knows Kurultay's local gateway and a key valid for its run alone. The gateway sends each request to one model, and moves it to the next one when a model hangs, fails or slows down.
4. **The result comes back.** Changed files with **View diff** and **Discard**, a merge request with a comment on the issue, or review comments on GitLab or Azure DevOps.

### Resilience

| Situation | What Kurultay does |
|---|---|
| A model does not answer in a session, a review or a Manual Jira issue (10 min of silence – *Settings › Models › Wait for an answer* –, or an error at once) | You are asked, in the work itself: go on with another model – the work stays on it from then on – or try the same one again, which happens by itself after 60 s. |
| The same in an Auto Jira issue, which nobody watches | The work goes on with the most available, fastest model, the primary one first, and carries its conversation along. |
| The connection drops, or every model is down | Retries with backoff and keeps trying. A Jira issue is paused after `jira.maxWaitMinutes` and resumed later from where it stopped. |
| `429` / `503` with `Retry-After` | Waits as long as asked; `requestsPerMinute` spaces requests for rate-limited providers. |
| A truncated answer | Cut-off JSON or tool calls are asked again with a larger limit; plain text is continued. |
| A model writes its tool call as text instead of calling the tool | It is asked once more; when it does so again, the work ends as failed and says why – text is never run as a call. |
| A model answers with nothing, or only thinks | The work ends as failed and says so – not as done. |
| A turn you do not want | Kurultay records the folder before every turn: **Discard** puts every file back. Files you changed since are named and left alone. |

## Quick start

**1. Get the package.** Download from the [latest release](https://github.com/ozknScalebor/kurultay/releases) and copy it to the closed network:

| Package | For |
|---|---|
| `Kurultay.exe` | Windows desktop app (portable, no setup) |
| `Kurultay.json`, `Kurultay.zip.001` … | The same app for its self-update: upload them side by side to the download server (e.g. Confluence attachments) – [how](docs/desktop.md) |
| `Kurultay-desktop-x86_64.AppImage` | Linux desktop app |
| `kurultay-cli-portable-win32-x64.zip`, `kurultay-cli-portable-linux-x64.tar.gz` | Command line, with its own Node.js and the agents |
| `kurultay-cli.tgz` | Command line for an existing Node.js ≥ 20 (`npm install -g`) |

**2. Configure your models.** Copy [`config_template.json`](config_template.json) to `~/.kurultay/config.json` and fill in the `<...>` values. The smallest configuration:

```json
{
  "baseUrl": "http://10.0.0.11:8000/v1",
  "apiKey": "${KURULTAY_API_KEY}",
  "models": ["devstral-small-2", "gpt-oss-120b"]
}
```

**3. Start working.** Open the desktop app, or use the command line:

```bash
cd /my/project
kurultay probe                         # once: measure the models
kurultay run "Add DMA support to the UART driver; existing tests must pass"
kurultay ask "Where are the UART interrupts handled?"
kurultay jira --watch                  # Jira issues → merge requests
```

## Desktop app

Projects and sessions, Jira issues, a work queue, reviews, notes, skills and settings, in one window with dark and light themes.

- **Sessions.** One conversation per session with the chosen agent. Steps, edits and commands appear as they happen. The agent asks before it runs a command (*Allow*, *Allow all commands for this session*, *Reject*). A session's agent left without a message for 15 minutes is closed to free its memory; the next message starts it again on the same conversation, all of it.
- **Plans and comments.** Comment on the steps of a plan, then *Revise the plan* or *Do it*. In *View diff*, comment on any line of a change and send the comments to the agent together.
- **Git panel.** Branch and upstream, stage, a commit message written by the model, pull, switch branch. **Commit**, **Push** and **Create merge request** work the same beside a session and a Jira issue: the first commit asks on which branch – a new one, or the one you are on – and nothing is asked after it.
- **Jira.** Issues with their state and a step-by-step work log, *Run*, *Queue* (the app does not look at Jira by itself – `kurultay jira --watch` does, on the command line), notes on top of an issue, *Pause* and *Resume*.
- **Review.** Open merge requests in groups (being reviewed, draft, unreviewed, changed since review, reviewed). A review is a draft until you publish it. **Fix with AI** does the comments of any merge request right there: the agent weighs them in a work tree of its branch, you choose *Do it* or *Skip* for each, and **Push and answer** sends the commits and answers the comments. *Local* reviews what is not committed in a project, with **Apply** for each suggested fix; it goes on in the session that made the change.
- **Settings.** Models, agents, Jira and Git (GitLab or Azure DevOps – the one with a token is used), each with a test. The app updates itself from a file server such as a Confluence attachment.

→ The full guide: [docs/desktop.md](docs/desktop.md)

## Command line

| Command | What it does |
|---|---|
| `kurultay` | The agent's own terminal interface, on Kurultay's models |
| `kurultay run "<task>"` | The agent does the task in the project folder (`--continue`, `--agent`, `--yes`) |
| `kurultay ask "<question>"` | The agent reads the project and answers; nothing changes |
| `kurultay probe` | Measures the models and saves their profile |
| `kurultay jira` | Jira issues → merge requests (`--watch`, `--issue ABC-12`, `--dry-run`, `startup`) |
| `kurultay eval <suite>` | Measures quality on a task suite with hidden tests |
| `kurultay init`, `skills`, `status` | Project template, skills, models and agents |

## Jira → merge request

Press *Run* (or *Queue*) on an issue assigned to you and choose where the work is done: a project on your computer, or a repository of the git server and its branch. On the command line (`kurultay jira`) the description of the issue names them: `@kurultay{repo:<url>,target_branch:dev}`. Kurultay then:

1. clones the repository and opens a branch for the issue (`kurultay/ABC-12`);
2. lets the agent do the issue unattended, and takes in new `@kurultay` comments while it works;
3. commits the Conventional Commits way (`fix: …`), pushes, opens the merge request and comments on the issue;
4. follows the pipeline; a failure caused by the change is fixed on the same branch (in the app with the issue's next *Run*);
5. counts the comments on its merge request (a badge in Review); **Fix with AI** there weighs them with you, does what you choose on the same branch and answers each comment.

→ Details and settings: [docs/jira.md](docs/jira.md)

## Configuration

| File | Holds |
|---|---|
| `~/.kurultay/config.json` | What you must enter: model servers and keys, Jira and GitLab or Azure DevOps access (`GITLAB_TOKEN` and `AZURE_TOKEN` can give the tokens) |
| `~/.kurultay/settings.json` | Every other setting with its default; the app's Settings screen edits it |
| `<project>/kurultay.config.json` | Project settings such as build and test commands |

Values can use environment variables: `"${JIRA_TOKEN}"`, or `"${KEY:-default}"`.

→ Every field: [docs/configuration.md](docs/configuration.md)

## Security

- **No internet for the agents.** A local fence refuses every outgoing connection and records the attempt.
- **No real keys for the agents.** Endpoints and API keys stay in Kurultay; the agent gets a local key for its run.
- **Permissions.** Sessions ask before commands; Jira work refuses anything outside its work tree; reviews are read-only.
- **Credentials.** Git credentials come from an inline helper: they are never written to disk or into a URL, and are masked in every message.

## Rules and skills

Rules (`~/.kurultay/projects/<project>/rules/*.md`) and [Agent Skills](https://agentskills.io) (`~/.kurultay/skills`, or per project) are given to every new agent session. Skills tagged `review` steer reviews by language and standard (C, C++, Java …); skills tagged `deliver` name branches and commits. The agents also read `AGENTS.md` and their own files.

## Limitations

- How well a task is solved depends on the agent and, above all, on the models; `kurultay eval` measures both.
- An agent needs a model with native tool calls and a context window of at least 16K tokens; a session has room from 24K on.
- No IDE plug-in: Kurultay is a desktop app, a command line and a library.
- The Windows exe is not code-signed, so SmartScreen asks once (*More info → Run anyway*).

## Development

```bash
npm ci
node scripts/fetch-agents.mjs   # the bundled agents
npm test                        # unit, integration and CLI tests against mock servers
npm run lint
```

→ Tests, CI, benchmarks and sample projects: [docs/development.md](docs/development.md)

## License

MIT. The bundled agents keep their own licenses ([THIRD-PARTY-AGENTS.md](THIRD-PARTY-AGENTS.md)).
