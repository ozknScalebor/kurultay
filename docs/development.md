# Development, tests and benchmarks

## Tests

```bash
npm ci
node scripts/fetch-agents.mjs   # the bundled agents (for the agent contract tests and the packages)
npm run build
node scripts/claude-code.mjs ~/claude-code   # the third agent, for its contract tests; its last line names the variable to set
npm test                        # unit + integration + CLI against mock LLM servers and a scripted ACP agent
npm run lint                    # ESLint
npm run test:coverage           # coverage thresholds: lines ≥ 96%, branches ≥ 88%, functions ≥ 94%
npm run test:agents             # each agent's contract tests, against the real agent program
npm run test:package            # offline packaging + install without internet + portable launcher
```

| Layer | What is tested |
|---|---|
| `test/unit` | The gateway (keys, the kept Jira model, failover, usage, Kurultay's tools), the ACP driver and permission policies, the agent specs and Agent Core, the bridge to Claude Code (with a stand-in for its program, `test/fake-claude.ts`), the fence, checkpoints, router and OpenAI client, the probe, CI pipeline and build detection, skills, reviews, the desktop service parts, configuration |
| `test/integration` | The desktop service end to end with a scripted ACP agent: sessions, questions, Stop, Discard, the Agents tab, the Jira work through the agent to the merge request, reviews (GitLab and local), the eval and SWE-bench harnesses |
| `test/cli` | The real CLI as a child process: `init`, `probe`, `skills`, `status`, `tui`, `run` (`--continue`, `--agent`, `--yes`), `ask`, `eval`, `jira`, `swebench`; exit codes and error messages |
| `test/agents` | One contract per agent, against the real agent program (Claude Code: the one of the computer, skipped when there is none) and a scripted model: the ACP handshake and the pinned version, an answer through the gateway with the local key only, a file written with the agent's own tool, a command asked first, read-only, Stop, switching the model, the Kurultay MCP tool, resuming after a restart, nothing written into the project or the user's home, every outgoing connection refused. In CI each agent runs on Linux and Windows, the two of the package also from the packaged app |
| `test/package` | `npm pack` contents, installation without a registry, portable bundle with an embedded Node |
| `desktop/test` | The desktop app in its real window (Electron, Playwright): every screen and button against mock models, a fake Jira and GitLab and a local repository. In CI it runs on the packaged app on Linux and Windows |

## GitHub Actions

**Release tests** (`.github/workflows/ci.yml`) run on every push and gate every release: static checks, unit, integration and CLI tests (Linux/Windows), sample projects, build detection, the agents' contracts, the desktop app (packaged, window tests, portable exe / AppImage), the coverage gate and the offline packages. **Cutting a release:** push a tag such as `v0.5.0`, or bump the version in `package.json` and push to `main` with the release marker in the commit message; once the tests pass, the command-line packages and the desktop app are attached to a GitHub release.

**Benchmark** (`.github/workflows/bench.yml`, by hand) and **real-world problems** (`.github/workflows/real-world.yml`) run with real models; the SWE-bench workflow grades pushed predictions with the official harness.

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

## Sample projects and task suites

[`samples/`](../samples/) contains two medium-sized, deliberately buggy projects for trying Kurultay with your own models: a **Java 8 inventory/order** system (dependency-free `Build.java`, a JDK is enough) and a **C++17 telemetry** library (CMake + CTest, ASan/UBSan). Each has 8 bug and 2 feature tasks ([java](../samples/java-inventory/TASKS.md), [c++](../samples/cpp-telemetry/TASKS.md), written as user reports), hidden acceptance tests and reference solutions:

```bash
kurultay eval samples/evals/java-inventory --agent opencode
kurultay eval samples/evals/cpp-telemetry --validate
```
