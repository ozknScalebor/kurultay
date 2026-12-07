## Report — T1: wrong digits for long double just below a power of 10, with precision

### Root cause (traced and confirmed)

The precision path for non-fast floats (x87 80-bit `long double`) goes through `format_float` → `format_dragon` in `include/fmt/format.h`:

1. `format_float` (include/fmt/format.h:~3476) estimates the decimal exponent `exp10` from a log2→log10 approximation (`(f.e + count_digits<1>(f.f) - 1) * inv_log2_10`), which can be **off by one**.
2. `format_dragon`'s `fixup` block