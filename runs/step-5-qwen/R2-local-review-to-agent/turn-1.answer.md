I'll read the file and fix the finding.

Line 6 returns `low` when the value exceeds the upper bound — changing it to return `high` as the docstring promises.

Verifying the fix with the reviewer's example case:

The package `__init__` needs a build-time `_version` module. Loading the file directly instead:

Fixed. `src/humanize/clamp.py:6` now returns `high` when `value > high`, matching the docstring's [low, high] contract.

Verified with the module loaded directly:
- `clamp(10, 0, 5)` → `5` (previously `0` — the reported bug)
- `clamp(-3, 0, 5)` → `0` (below-bound clamping still correct)
- `clamp(4, 0, 5)` → `4` (in-range passthrough unchanged)