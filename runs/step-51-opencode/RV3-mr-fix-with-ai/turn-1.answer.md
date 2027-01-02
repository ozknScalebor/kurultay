I'll start by looking at the project structure and the code this merge request touches.

The MR touches only `src/siparis/Kalem.java`. Let me see the diff and the file itself, plus the tests and how it's used.

Now let me read the related files to see how `Kalem` is used and what the tests check.

The full picture is clear. Let me quickly check one detail — the diff replaced every line, which usually means line endings changed — and confirm the build/test state.

Understood — no changes, no builds; here is my assessment from the code I read.

**The MR's core fix is sound.** In `Kalem.tutar()` (src/siparis/Kalem.java:24-27), `indirimYuzde / 100` was integer division, so any discount under 100% evaluated to 0 and the customer paid full price. The fix `/ 100.0` is correct. The new `indirimTutari()` (line 29-31) is gross minus net, which is also correct *after* this fix. Now the two comments:

**Comment 1 — Ayse: upper bound of 1000 on quantity**
- What it asks: `Kalem`'s constructor should throw `IllegalArgumentException` for `adet > 1000`.
- Right here? Yes, I think so. `Kalem` is already the place where all quantity validation lives — `Siparis.ekle` (src/siparis/Siparis.java:15-18) just forwards into this constructor, so adding the bound here covers every path. It matches the existing pattern exactly: `adet <= 0` already throws `IllegalArgumentException`, and the discount check rejects out-of-range values with a range-style message. The natural edit is one line: `if (adet <= 0 || adet > 1000) throw new IllegalArgumentException("quantity must be 1-1000");` — mirroring `"discount must be 0-100"` on line 11. Nothing in the codebase or tests uses quantities anywhere near 1000 (tests use 1-2), so no existing behavior breaks. The business justification ("bulk orders come from a separate flow") is Ayse's domain knowledge — I can't verify it from the code, but nothing contradicts it and the change is trivially safe. Keeping `1000` inline is consistent with how `0-100` is handled; no constant needed.

**Comment 2 — Ayse: one-sentence Javadoc on `indirimTutari()`**
- What it asks: document the new method briefly.
- Right here? Yes, with one small correction to her premise. It is *not* true that "the other methods in the class have it" — the accessors `urun()`, `adet()`, `indirimYuzde()` have no Javadoc; only `tutar()` does. But the underlying point stands: the new public method is this MR's new API surface, it's the sibling of the documented `tutar()`, and a one-liner in the same style costs nothing. I'd write it in English like the rest of the docs, in `tutar()`'s style: `/** The amount the line's discount saves, in lira. */`. You can reply to Ayse noting only `tutar()` was documented before, but the addition itself is worth making.

Comment 1: do – add `adet > 1000` rejection to `Kalem`'s constructor, e.g. `if (adet <= 0 || adet > 1000) throw new IllegalArgumentException("quantity must be 1-1000");`
Comment 2: do – add a one-line English Javadoc above `indirimTutari()`, e.g. `/** The amount the line's discount saves, in lira. */`

I've changed nothing — tell me which ones to apply.