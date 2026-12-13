# Third-party agents bundled with Kurultay

Kurultay ships the ready-made coding agents below inside its packages. Each one is the
publisher's own released build, pinned by version and checksum in `agents.lock.json`, and is
**not modified**: Kurultay starts it as a separate program and talks to it over the Agent Client
Protocol (ACP). Kurultay's own MIT license does not cover these programs; each keeps its own.

Every agent's license text is in `licenses/agents/<agent>/` and travels with the bundled agent
(`agents/<agent>/LICENSES/` in the packages). Where a publisher ships a third-party notices file
with its build, it stays next to the program, unchanged.

| Agent | Version | License | Copyright | Source | Notes shipped with the build |
|---|---|---|---|---|---|
| OpenCode | 1.19.6 | MIT | Copyright (c) 2025 opencode | https://github.com/anomalyco/opencode | – |
| Qwen Code | 0.29.10 | Apache License 2.0 | Copyright 2025 Google LLC, Copyright 2025 Qwen | https://github.com/QwenLM/qwen-code | the licenses of its npm dependencies, in their packages |
| Goose | 1.63.0 | Apache License 2.0 | Copyright 2024 Block, Inc. | https://github.com/aaif-goose/goose | – |
| Cline | 3.0.76 | Apache License 2.0 | Copyright 2026 Cline Bot Inc. | https://github.com/cline/cline | `THIRD_PARTY_NOTICES.txt` |
| Oh My Pi | 19.6.0 | MIT | Copyright (c) 2025 Mario Zechner, Copyright (c) 2025-2026 Can Bölük, Copyright (c) 2026 Stencil Labs, Inc. | https://github.com/can1357/oh-my-pi | `THIRD-PARTY-NOTICES.txt` in its packages; the licenses of its npm dependencies, in their packages |

Helper programs bundled for an agent:

| Program | Version | License | Copyright | Source | Why |
|---|---|---|---|---|---|
| ripgrep | 15.1.0 | MIT or Unlicense (dual) | Copyright (c) 2015 Andrew Gallant | https://github.com/BurntSushi/ripgrep | OpenCode downloads it from the internet when it is missing; offline it must be there |
| Bun | 1.4.5 | MIT; it links JavaScriptCore/WebKit (LGPL-2) and other libraries statically (`licenses/agents/bun/LICENSE.md`) | Copyright (c) Oven | https://github.com/oven-sh/bun | Oh My Pi is a Bun program: the runtime is shipped with it (its npm package `@oven/bun-<platform>`) |

## What the licenses ask, and how Kurultay meets it

- **MIT (OpenCode, Oh My Pi, ripgrep, Bun):** the copyright notice and the permission notice are included
  with every copy – `licenses/agents/opencode/LICENSE`, `licenses/agents/omp/LICENSE`,
  `licenses/agents/ripgrep/`, `licenses/agents/bun/LICENSE.md`.
- **LGPL-2 (JavaScriptCore and WebKit inside Bun):** Bun is shipped unchanged as its publisher builds it;
  its license file says where the patched WebKit source is and how to relink Bun with a changed one.
- **Apache License 2.0 (Qwen Code, Goose, Cline):** a copy of the license is given with every copy
  (section 4a), the programs are unchanged so there are no modified files to mark (4b), their
  copyright and attribution notices are kept (4c), and none of them publishes a NOTICE file (4d).
  The names and trademarks of these projects are used only to say which program is bundled
  (section 6); Kurultay is not endorsed by their publishers.
- Kurultay passes configuration to the agents (settings files, environment variables) and does not
  link their code into its own.

## Upgrading an agent

Change the version, the npm integrity or download checksum in `agents.lock.json`, refresh the
license text in `licenses/agents/<agent>/` from the same release and update the table above in the
same commit. A unit test (`test/unit/agents-licenses.test.ts`) fails when a bundled agent has no
license text or when this file names another version than the lock file.
