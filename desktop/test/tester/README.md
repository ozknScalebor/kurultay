# The end-to-end tester

Opens the real desktop window and goes through every mode the way a developer does, against stand-ins for
everything Kurultay talks to; checks what is on the screen, on the disk and on the servers; times every step
and takes every prompt apart: the model's time, the person's, the app's own, and the gaps where nothing moved.

```
npm ci && npm run build
cd desktop && npm ci && node scripts/prepare.mjs      # --agents as well for --agent=opencode
cd .. && xvfb-run -a node desktop/test/tester/run.mjs [--only=jira,review] [--rounds=5] [--latency=250] [--agent=opencode]
```

The report goes to `desktop/test-output/tester/<time>/`: `report.md` (results, findings, where the time went,
each prompt's stages), `report.html` (a timeline per prompt), `trace.json` (everything recorded),
`agent-requests.json` (what the agent was told, request by request) and `shots/`.

| File | What it is |
|---|---|
| `run.mjs` | starts the stand-ins and the app, runs the scenarios, writes the report |
| `scenarios.mjs` | the scenarios: settings, a project (bug fix, question, plan, the agent asks, Discard, a message written while it works, Stop, the Git panel), Ask, Jira Auto with notes, Jira changed while it works, Jira Manual, Jira Local, review, a model that fails, a bug report, Azure DevOps |
| `world.mjs` | Jira, Confluence and GitLab on one server (real git repositories behind GitLab), Azure DevOps from `dist/test/fake-azure.js` (git over HTTP); every request recorded |
| `llm.mjs` | the repository's mock models behind a proxy that times every request; `adapt()` turns the scenarios' tool calls into a real agent's tools |
| `probe.mjs` | records what the window shows (Stop, what the agent does now, the steps, the agent's question, dialogs, toasts), the core's change events, long tasks, and times every call of the window to the core |
| `tester.mjs` | steps, checks that do not stop the run, prompts and their analysis |
| `report.mjs` | report.md and report.html |

`--rounds=N` repeats the project, Ask and review scenarios (a soak): the report shows whether prompts get slower
or the app's memory grows round after round. `--agent=opencode` runs the real bundled OpenCode instead of the
repository's scripted stand-in.
