The tool limit has been reached, so let me report exactly where things stand.

## What I found

**Bug** (reproduced first in `.kurultay-scratch/repro.cc`, failing exactly as described):
- `fmt::format("{:.20e}", ld1)` with `ld1 = ldexp((long double)0x83126e978d4fdf3bULL, -73)` printed `0.99999999999999999996e-03` (leading `0`) instead of `9.99999999999999999958e-04`.
- `ld2 = ldexp((long double)0xe596b7b0c643c719ULL, 79)`: `{:.0f}` printed a leading `0` before the 44 digits, `{:.19e}` printed `1