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
| OpenCode | 2.7.0 | MIT | Copyright (c) 2025 opencode | https://github.com/anomalyco/opencode | – (its program carries a ripgrep 16.0.0 of its own: MIT or Unlicense, the texts in `licenses/agents/ripgrep/`) |
| Qwen Code | 0.36.1 | Apache License 2.0 | Copyright 2025 Google LLC, Copyright 2025 Qwen | https://github.com/QwenLM/qwen-code | the licenses of its npm dependencies, in their packages |

Helper programs bundled for an agent:

| Program | Version | License | Copyright | Source | Why |
|---|---|---|---|---|---|
| ripgrep | 15.1.0 | MIT or Unlicense (dual) | Copyright (c) 2015 Andrew Gallant | https://github.com/BurntSushi/ripgrep | for the agent's searches and its commands; without it OpenCode unpacks the one it carries into the home folder |

A library that is part of Kurultay's own code (it reads the text of attached PDF files):

| Library | Version | License | Copyright | Source | Why |
|---|---|---|---|---|---|
| unpdf | 3.1.0 | MIT | Copyright (c) 2023-PRESENT Johann Schopplich | https://github.com/unjs/unpdf | its build of PDF.js for use without a browser, one file (`dist/src/attachments/pdfjs.mjs`) |
| PDF.js | 6.5.438 | Apache License 2.0 | Copyright Mozilla Foundation | https://github.com/mozilla/pdf.js | in that file, unmodified by Kurultay; the licenses of the decoders it carries are beside its own |

Their license texts are in `licenses/pdfjs/`.

## Claude Code

Claude Code is **not part of this package**, and nothing of it is: it is a commercial program of Anthropic PBC, used under [Anthropic's own terms](https://code.claude.com/docs/en/legal-and-compliance), which do not let others hand it on. Kurultay starts the one a person installed on the computer, as a separate program, with options, variables and settings its makers documented (`agents/schemas/claude.json` describes the settings, in Kurultay's own words), and changes nothing in it. Whether its terms fit your use is between you and Anthropic.

"Claude" and "Claude Code" are trademarks of Anthropic, used here only to say which program is meant. Kurultay is neither made nor endorsed nor supported by Anthropic.

## What the licenses ask, and how Kurultay meets it

- **MIT (OpenCode, ripgrep):** the copyright notice and the permission notice are included
  with every copy – `licenses/agents/opencode/LICENSE`, `licenses/agents/ripgrep/`.
- **Apache License 2.0 (Qwen Code):** a copy of the license is given with every copy
  (section 4a), the program is unchanged so there are no modified files to mark (4b), its
  copyright and attribution notices are kept (4c), and it publishes no NOTICE file (4d).
  The names and trademarks of these projects are used only to say which program is bundled
  (section 6); Kurultay is not endorsed by their publishers.
- **PDF.js and unpdf:** their license texts and copyright notices are included with every copy
  (`licenses/pdfjs/`); the file is the one unpdf publishes, unchanged.
- Kurultay passes configuration to the agents (settings files, environment variables; for OpenCode
  also a plugin of Kurultay's own, `agents/opencode/`, which OpenCode loads through its plugin
  interface) and does not link their code into its own.

## Upgrading an agent

Change the version, the npm integrity or download checksum in `agents.lock.json`, refresh the
license text in `licenses/agents/<agent>/` from the same release and update the table above in the
same commit. A unit test (`test/unit/agents-licenses.test.ts`) fails when a bundled agent has no
license text or when this file names another version than the lock file – the same for the PDF library
and `package-lock.json`.
