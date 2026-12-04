I cannot answer this question from the provided project context, because the context contains no code at all.

## What the context actually shows

- **The analysis reports an empty codebase**: the Architecture Summary explicitly states **"0 files, 0 lines of code"**, no detected languages, no entry points, an empty directory tree, and an empty module dependency graph (`flowchart LR` contains no nodes).
- **The `# RELEVANT CODE` section is empty** — no source snippets were included.
- **The `# REPO MAP` section is empty** — no file paths exist to cite.
- The Project Notes confirm: *"No representative source files, module list, or directory tree were provided."*

## Why I won't guess

There is no `TextBox` class anywhere in the provided material — no class definition, no drawing/rendering functions, no framework hints. Describing "how text is drawn" would require inventing an implementation, which the project notes explicitly prohibit: *"Treat every command, convention, and dependency as unknown until confirmed by reading the repository; do not invent tooling or assumptions in your output."*

## How to get a real answer

1. **Verify the repository actually contains the code** — the analysis warns that either the repo is genuinely empty or the sources were not included in the analysis.
2. **Re-run the analysis with the actual source files**, or provide the file containing the `TextBox` class (e.g., its real path and contents) as relevant code.
3. Once that code is available, I can point to the exact drawing method (e.g., a `draw()`/`render()`/`paint()` routine), the text-rendering API it calls, and how layout, wrapping, and clipping are handled — with specific file paths and line references.