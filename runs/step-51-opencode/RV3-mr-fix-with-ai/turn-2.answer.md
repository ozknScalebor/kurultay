I'll apply both changes to `src/siparis/Kalem.java` — they're small, independent edits.

Both edits are in. Let me verify with the project's build/test commands.

Tests pass. Let me check the working tree and clean up the build output I generated.

The working tree contains only the `Kalem.java` change. Let me show the final result.

Both chosen changes are applied to `src/siparis/Kalem.java`, nothing else touched:

- **Comment 1** — the constructor check on line 10 now rejects quantities above 1000 with the same `IllegalArgumentException` pattern as before, with a range-style message mirroring the discount check (`"quantity must be 1-1000"`). Since `Siparis.ekle` delegates to this constructor, every path is covered.
- **Comment 2** — `indirimTutari()` got a one-line Javadoc on line 29, in the same style as the existing `tutar()` doc (`/** The amount the line's discount saves, in lira. */`).

Verification: compiled and ran the project's test command — `all tests passed`. The generated `out/` directory was removed afterwards; the working tree contains only the `Kalem.java` modification, uncommitted for your review.

Comment 1: done
Comment 2: done