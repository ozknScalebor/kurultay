I'll review the file in question first to understand the issue.

The bug is confirmed: on line 6, when `value > high`, the function returns `low` instead of `high`. Let me check for existing tests/usages so I can validate the fix afterwards.

Let me check if the new `src/humanize/clamp.py` module is imported anywhere, so I understand its usage context.

The new helper is a standalone module in the uncommitted changes. The fix is straightforward — line 6 should return `high` instead of `low`. Applying the reviewer's suggested fix:

Now let me verify the fix by reading the file and testing the behavior with Python:

The package `__init__.py` needs a build-generated `_version` module. I'll load `clamp.py` directly instead, bypassing the package import:

The review finding is fixed and verified. ✅

## Summary

**Issue (major):** In `D:\a\_temp\run-work\humanize-1797142113332\humanize\src\humanize\clamp.py`, the `clamp` helper's upper-bound branch returned `low` instead of `high`, contradicting its docstring ("Return value limited to the range [low, high]"). For example, `clamp(10, 0, 5)` returned `0` instead of `5`.

**Fix applied (exactly as the reviewer suggested):**

```python
def clamp(value, low, high):
    """Return value limited to the range [low, high]."""
    if value < low:
        return low
    if value > high:
        return high   # was: return low
    return value
```

**Verification:** I loaded the module directly (bypassing the package `__init__.py`, which requires a build-generated `humanize._version` module not present in the workspace) and ran assertions covering all cases:

- `clamp(10, 0, 5)` → `5` (the reviewer's failing example — now correct)
- `clamp(-5, 0, 5)` → `0` (below lower bound)
- `clamp(3, 0, 5)` → `3` (in range)
- `clamp(0, 0, 5)` and `clamp(5, 0, 5)` → boundary values unchanged
- `clamp(7.5, 1.5, 2.5)` → `2.5` (floats)

All assertions passed. Note: this new helper isn't imported anywhere else yet, and the unrelated `humanize.clamp` formatting function in `src/humanize/number.py` was untouched, so no other code is affected.