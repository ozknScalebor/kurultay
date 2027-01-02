# Configuration

## Where the settings live

| File | Used for |
|---|---|
| `~/.kurultay/settings.json` | Every setting with its default – model timeouts, the agents, build and tests, skills, MCP servers, Jira and GitLab timings, updates – written on the first start and completed with the settings a newer version adds (the values in it are never changed), so they can be found and changed; the desktop app's Settings screen edits it and explains each one. An empty text means "not set", `auto` and `0` mean "Kurultay decides" where the setting says so. Lowest priority: the files below win |
| `~/.kurultay/config.json` | What has to be entered: the models and keys, Jira and GitLab access – for every project. Copy [`config_template.json`](../config_template.json) there and fill it in. `KURULTAY_HOME` moves the folder |
| `<project>/kurultay.config.json` (or `config.json` in the project's folder under `~/.kurultay/projects/`) | Project settings: build/test commands, rules. **Without endpoints it extends the user file** – the project only carries what is its own. With endpoints it replaces the user file |
| `--config <file>` | An explicit file (CI, the bench); the project's own file is still merged on top of it |
| `~/.kurultay/` (the rest) | One layout for the desktop app and the command line: `console.json` (recent projects), `sessions/` (the app's sessions), `jira-state.json` (the issues), `jira.log`, `jira-logs/` (each issue's work log), `jira-progress/`, `jira-work/` (the clones and work trees), `projects/` (each project's skills, rules and the agents' own state), `checks.json` (the last connection tests). Files of versions up to 0.2.4 in `~/.kurultay/desktop/` are moved there once |

The files are plain JSON (the `//` comments below are explanations only – leave them out). Any string can use environment variables: `"${JIRA_TOKEN}"` or `"${KURULTAY_API_KEY:-none}"` with a default, so keys and passwords need not be written into the file. `kurultay init` writes a project file with the build/test commands it guesses (CMake, Meson, Maven, Gradle, Cargo, Go, npm, pytest, Make).

## Starting from the template

[`config_template.json`](../config_template.json) lies in the Kurultay folder (next to `kurultay.cmd` in the portable package). Copy it as your user configuration:

```bat
mkdir %USERPROFILE%\.kurultay
copy C:\kurultay\config_template.json %USERPROFILE%\.kurultay\config.json
```

(Linux: `cp config_template.json ~/.kurultay/config.json`.) It has only what you have to enter – the LLM server, the models, an optional helper model, Jira and GitLab access – with a `$comment` in every section; everything else has a default and is in `settings.json`, which Kurultay writes next to it on the first start. Every value you have to enter is written as `<...>` – e.g. `"baseUrl": "<address of your LLM server, ending in /v1 – e.g. http://10.0.0.5:8000/v1>"`. Replace them and delete the sections you do not use. Until then Kurultay does not start but names what is left:

```
~/.kurultay/config.json still has values to fill in: baseUrl, apiKey, models[0], jira.url, jira.token – replace each <...> with your value, or delete a section you do not use (jira, gitlab, helper).
```

## The smallest configuration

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

- The gateway picks the model by the probe's scores when a work starts. When it stops answering, you are asked how to go on; an Auto Jira issue goes on with another model by itself (see [Resilience](../README.md#resilience)).
- **`verify`** gives the agent the project's build and test commands (*Build and tests of this project* in its first message). Without them Kurultay takes them from the project's CI pipeline or build system when it can.
- Examples: [`examples/kurultay.config.simple.json`](../examples/kurultay.config.simple.json), [`examples/kurultay.config.full.json`](../examples/kurultay.config.full.json).

## Several servers and a helper model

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

## Reference

Every field is optional unless marked *required*; the defaults are what Kurultay uses without the field. Any field can go into any of the files above; by habit the access fields (endpoints, `jira.url`/`token`, `gitlab.*`) live in `config.json` and the rest in `settings.json`.

### Endpoints (`endpoints[]`, or the top-level `baseUrl` / `apiKey` / `models`)

| Field | Default | Meaning |
|---|---|---|
| `name` | `main` | Short unique name, the part after `@` in model keys |
| `baseUrl` | *required* | OpenAI-compatible base URL, e.g. `http://10.0.0.11:8000/v1` (vLLM, llama.cpp, Ollama, LM Studio, TGI, LiteLLM, SGLang) |
| `apiKey` | – | Sent as `Authorization: Bearer …`; local servers often accept any value |
| `models` | discovered | Model ids to use; strings or `{ "id": …, "apiKey": … }` |
| `maxConcurrency` | no limit | Most requests at the same time for this server (shared by its models); the rest wait in line. Set it only when the server or the provider plan needs a cap |
| `requestsPerMinute` | no limit | Requests are spaced to stay under a provider limit (NVIDIA NIM free tier: 40); servers with the same URL and key share it |
| `timeoutMs`, `firstTokenTimeoutMs`, `idleTimeoutMs` | from `llm` | Watchdog times for this server |
| `headers` | – | Extra HTTP headers |
| `roles`, `rolesOnly` | – | Default roles for its models; `rolesOnly: true` limits them to those roles (what `helper` sets) |
| `disabled` | `false` | Keep the entry but do not use it |

### Models (`models` – a map keyed by `name@endpoint` or `name`)

| Field | Default | Meaning |
|---|---|---|
| `apiKey` | the endpoint's | Key for this model only |
| `contextWindow` | probe / server / model family | Context size in tokens (when the server reports none and the family is unknown) |
| `maxOutputTokens` | model dependent | Upper limit for one answer |
| `nativeTools` | probe | Force native tool calling on or off – an agent needs it |
| `images` | probe | Whether the model sees pictures: `true` sends them to it, `false` never does. Without it the models' test decides (it shows each model a small picture), and a server that refuses a picture is believed until the next message with one |
| `roles`, `rolesOnly` | probe scores | Pin roles (`coder`, `fast`, `summarizer`, …); `rolesOnly` uses the model only for them |
| `temperature`, `preset`, `thinking`, `extraBody` | publisher preset | Sampling of the model's requests; `thinking: true` keeps a hybrid model's hidden reasoning on |
| `timeoutMs`, `firstTokenTimeoutMs`, `idleTimeoutMs` | from the endpoint / `llm` | Watchdog times for this model |
| `disabled` | `false` | Leave the model out |

### `llm` – requests, watchdogs, failover

| Field | Default | Meaning |
|---|---|---|
| `answerWaitMs` | `600000` | Sessions, reviews, Jira works: a model silent this long, before its answer or in the middle of it → you are asked how to go on, an Auto Jira issue goes on with another model (at least 60000; never shorter than the two times below) |
| `firstTokenTimeoutMs` | `180000` | Small requests beside the work (a title): no first token (text, reasoning or tool call) within this time → the model counts as not answering (0 = off) |
| `prefillMsPerToken` | `2` | Extra first-token time per prompt token (long prompts need prefill time) |
| `idleTimeoutMs` | `90000` | Small requests: the stream is cut after this much silence (0 = off) |
| `timeoutMs` | `600000` | Upper limit for one request |
| `timeoutRetries` | `0` | Further tries on the same model after a timeout before failing over |
| `timeoutCooldownMs` | `120000` | Quarantine of a model that timed out (doubles on repeats, at most ×8; 0 = off) |
| `quickStructured` | `true` | Short structured answers are asked without hidden thinking |

### `agents` – who does the work

| Field | Default | Meaning |
|---|---|---|
| `agents.session`, `agents.jira`, `agents.review` | `opencode` | The agent of a desktop session, of the Jira work and of reviews: `opencode`, `qwen`, `claude` ([installed by you](#claude-code)) |
| `agents.claudePath` | – | The Claude Code to start, when Kurultay does not find it by itself, or another one than the first it finds: a full path, one in your home (`~/…`) or with a variable (`${NAME}`). It counts in `settings.json`, `config.json` and the file of `--config`, not in a project's `kurultay.config.json`: a repository does not name a program that is started |
| `agents.jiraModel` | the best one an agent can use | The model of the Jira work, Auto and Manual, unless one is chosen for the issue beside its Run |
| `agents.permissions` | `ask-commands` | What the agent of a session asks before: `ask-commands`, `ask-all`, `auto` |
| `agentCore.<agent>` | – | The agent's own settings (*Settings › Agents › Agent Core*); the ones Kurultay decides (the gateway, telemetry, updates, permissions, MCP) are refused |
| `verify.build`, `verify.test`, `verify.lint` | from the CI pipeline / build system | The project's commands, told to every new agent session |
| `skills.paths`, `skills.disabled`, `skills.includeUser` | –, –, `true` | Extra skill folders, skills to leave out, also the user's own folders (`~/.agents/skills` …) |
| `mcp.servers` | – | The user's stdio MCP servers, given to every agent run: `{"tracker": {"command": "node", "args": ["mcp.js"]}}` (`enabled: false` keeps one without starting it) |
| `stateDir` | `.kurultay` | Where the state of a project is kept. The default: `~/.kurultay/projects/<project>` – nothing is written into the project |

**Build and test commands when none are configured.** A skill may give them in its front matter (`build:` / `test:`); otherwise Kurultay reads the project's CI pipeline – `.gitlab-ci.yml` (with its local `include:` files), `.github/workflows/*.yml`, `azure-pipelines.yml`, `bitbucket-pipelines.yml`, `.drone.yml`, `.woodpecker.yml` – and takes the commands of the build and test tools (Maven, Gradle, CMake/CTest, Make, Meson, npm, dotnet, Go, Cargo, pytest …), leaving out deploy, publish, container and install steps; a command with a variable the pipeline does not set waits for `verify.variables`. Without a usable pipeline the project's build system decides (CMake presets for this OS, Maven/`mvnw`, Gradle, Meson, .NET, Cargo, Go, npm scripts, pytest, Make). `kurultay init` writes what it found into the project file.

### Claude Code

Kurultay works with the **Claude Code on your computer**; it does not bring one along ([why](../THIRD-PARTY-AGENTS.md#claude-code)). Install it once (`npm install -g @anthropic-ai/claude-code`, or its makers' installer), version 2.1.327 or newer, and choose it in *Settings › Agents*. Kurultay looks on the PATH and where its installer, npm, nvm, fnm, Volta, pnpm, Yarn, Bun, mise, asdf and Homebrew put it; *Settings › Agents › Place of Claude Code* (`agents.claudePath`) names another one. While there is none, *Settings › Agents* and `kurultay status` say so, and work that was given to it goes to another agent, with a line that says so – also when it is too old, or does not start; a command that names it (`--agent claude`) ends with the reason. *Check* starts the program itself: it says so when it is there and cannot run.

**On a closed network** copy it from one with internet: the npm package of your system (`npm pack @anthropic-ai/claude-code-win32-x64`, `…-linux-x64`) holds the whole program, one file of about 300 MB. Unpack it into a folder of its own and name that folder, or `claude.exe` in it (Linux: `claude`), in *Place of Claude Code*.

- It needs **no account and no log-in**: it gets Kurultay's own gateway as its server and a key that holds for one run. Its requests go to your models, with the next one taking over when a model fails, as for the other agents.
- It **reaches nothing outside**: updates, telemetry, its web tools, cloud sessions and its marketplace are off, and Kurultay's network fence refuses what is left.
- **Your own use of it stays as it is.** It works with a folder of its own in Kurultay's; your log-in, your settings and your conversations in `~/.claude` are neither read nor changed. Only your skills there (`~/.claude/skills`) are told to every agent, unless `skills.includeUser` is off. Your `CLAUDE_…` and `ANTHROPIC_…` variables do not count in Kurultay.
- A project's `CLAUDE.md` counts, and its `AGENTS.md` where there is none or where that one names it (`@AGENTS.md`); in a session so do its `.claude` settings, commands, skills and sub-agents. In a Jira work and in a review its settings are not read: they start programs and allow things. Its rules are told all the same, by Kurultay: `CLAUDE.md` in the folder and in those below, `.claude/rules` – one for some files (`paths`) with the first of them –, and the files of the project they name with `@`. They are there again when a long conversation was shortened, and every sub-agent has them. What you leave out with *Claude Md Excludes* (`agentCore.claude.claudeMdExcludes`) is left out everywhere, also in the work tree of a Jira issue.
- It says more to the model before the work begins than the other agents do: for a session a context window of 32K tokens and more is right, 16K is the least; a review works from 8K.
- In `kurultay tui` you have its own terminal interface; at the first start it asks what it asks everybody (the colours, whether you trust the folder).
- An MCP server of yours that does not answer holds a conversation up for a minute, not longer; the log of the work names it. Jira works and reviews leave it out for ten minutes then, and say so.
- What a company sets for the computer (managed settings of Claude Code) stands above everything, Kurultay's settings, too.

Claude Code is made for the models of its makers. With others it works as well as those models call tools; its makers give no support for that.

Old settings of Kurultay's own agent (`orchestrator`, `tools`, `index`, `embeddings`, `lsp`, the analysis and the context ladder) are ignored; the desktop app names them and removes them from `settings.json` when it saves.
