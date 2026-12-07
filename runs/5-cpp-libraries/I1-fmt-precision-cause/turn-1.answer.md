## Finding

Hata `include/fmt/format.h` içinde, `format_dragon()` fonksiyonunun **fixup** bloğundadır (`include/fmt/format.h:3256-3266`); tetikleyici koşul ise `format_float()` içindeki ondalık üs tahminidir (`include/fmt/format.h:3468-3479`). İz şöyle:

1. `fmt::format("{:.20e}", ld)` çağrısı `write()` → `format_float()` yoluna girer (`format.h:3809-3810`). `convert_float()` (`format.h:1929-1936`) `long double`'ı küçültmez (double'a çevirmez), değer 64 bitlik x87 mantissasıyla kalır; `is_fast_float<long double>` `sizeof(T) <= sizeof(double)` yüzünden `false` olduğundan (`format.h:891-894`) hızlı double yolu kullanılamaz ve Dragon4 (bigint) yolu çalışır.
2. `format_float()` (`format.h:3476-3479`) üssü yaklaşık hesaplar: `e = (f.e + count_digits<1>(f.f) - 1) * inv_log2_10 - 1e-10` → `(-73+64-1)*0.30103 ≈ -3.0103` → `exp = -3` ve `dragon::fixup` açılır; yani başlangıçta `D = value/10^(-3) = 0.99999999999999999995849…` (1'in hemen altında) varsayılır.
3. Fixup bu "üs bir fazla olabilir" durumunu düzeltmesi gereken yerdir (`format.h:3197`, 3472-3475 yorumu), ama koşul yalnızca en kısa temsil anlambilimine göre yazılmış:
   ```cpp
   bool shortest = num_digits < 0;                                    // format.h:3255
   if ((flags & dragon::fixup) != 0) {
     if (add_compare(numerator, *upper, denominator) + even <= 0) {   // format.h:3257
       --exp10; numerator *= 10; ...
     }
   ```
   Koşul "D, 10'a yuvarlanıyorsa" demek; D yuvarlanmadan da 1'in altında kalabilir. Bizim değer için üst sınır (`upper/den ≈ 5.3e-20`) `1-D ≈ 4.2e-23`'ten büyük olduğu için koşul yanlış çıkar, `--exp10` çalışmaz, `exp10 = -3` kalır.
4. Sonuç: üretilen 21 basamak `buf = "099999999999999999958"`, dönen `exp = -23` (`format.h:3297-3312`). `do_write_float()` (`format.h:2861, 2883`) noktayı ilk basamaktan sonraya koyar, `exp = -23+21-1 = -3` yazar → çıktı **`0.99999999999999999958e-03`**; doğrusu `printf("%.20Le")` çıktısı **`9.99999999999999999958e-04`** (nokta öncesi tek, sıfır olmayan basamak zorunludur). Aynı kök neden `{:.Nf}` yolunda `adjust_precision(num_digits, exp10 + 1)` (`format.h:3265`) üzerinden baştaki `0`'a basamak kaybı olarak taşınır.
5. Double'da görünmemesinin nedeni: çalışma zamanındaki double/float üssü bit düzeyinden tam hesaplar (`format.h:3511-3535`, `exp = -k`, hep `D ≥ 1`); fixup yolu yalnızca `long double`/`__float128` ve constexpr formatında çalışır. Mevcut testler (`test/format-test.cc:1849`, yalnız 6 haneli `392.65l`) bunu yakalamıyor.

## Goal

`format_dragon`'ın fixup kararı, temsil türünden (en kısa / sabit hassasiyet) bağımsız olarak "D < 1 mi?" sorusuna dayansın; `{:e}`/`{:f}` çıktıları `printf`'in `%Le`/`%Lf` çıktısıyla birebir aynı olsun.

## Steps

1. **`include/fmt/format.h` — `format_dragon()` (3256-3266, fixup bloğu):**
   ```cpp
   bool shortest = num_digits < 0;
   if ((flags & dragon::fixup) != 0) {
     bool decrement = shortest
         ? add_compare(numerator, *upper, denominator) + even <= 0
         : compare(numerator, denominator) < 0;
     if (decrement) {
       --exp10;
       numerator *= 10;
       if (num_digits < 0) {
         lower *= 10;
         if (upper != &lower) *upper *= 10;
       }
     }
     if ((flags & dragon::fixed) != 0) adjust_precision(num_digits, exp10 + 1);
   }
   ```
   Gerekçe: en kısa temsilde soru "D yuvarlanarak 10 olur mu?" (sınır tabanlı, yarıya-yuvarlama `even` terimiyle); sabit sayıda basamak üretiminde soru basitçe `D < 1` mi (ilk basamak kesin 0). `numerator/denominator ≥ 1` durumunda koşul her iki dalda da yanlış olduğundan en kısa yolun davranışı bit bit korunur; `upper`/`lower` çarpımı yalnızca `shortest` dalında kalır. Düzeltme sonrası bu değer için `exp10 = -4`, `buf = "999999999999999999958"` → çıktı `9.99999999999999999958e-04`, `{:.20f}` için `0.00100000000000000000` (her ikisi `printf` ile aynı).
2. **`test/format-test.cc` — `TEST(format_test, format_long_double)` (satır 1849):** mevcut `digits == 64` koruma deseniyle (bkz. 1721, 1748, 1764) regresyon testi (`<cmath>` satır 20'de zaten dahil):
   ```cpp
   if (std::numeric_limits<long double>::digits == 64) {
     auto ld = std::ldexp(static_cast<long double>(0x83126e978d4fdf3bULL), -73);
     EXPECT_EQ(fmt::format("{:.20e}", ld), "9.99999999999999999958e-04");
     EXPECT_EQ(fmt::format("{:.20f}", ld), "0.00100000000000000000");
   }
   ```
   Okunuş: `.20e` nokta sonrası 20 hane, `.20f` ondalık nokta sonrası 20 hane (C `printf` semantiği; toplam 21 anlamlı basamak).
3. **Başka değişiklik gerekmez** — `write()`, `do_write_float`, bigint, `adjust_precision`, yuvarlama/taşıma kodları sağlam; `format_hexfloat` (`{:a}`) 64 bit mantissayla doğrudan çalıştığından etkilenmez.

## Checks

- Kanonik derleme sıfır uyarıyla: `mkdir -p build && cd build && cmake -DCMAKE_BUILD_TYPE=Debug -DCMAKE_CXX_STANDARD=11 -DCMAKE_CXX_VISIBILITY_PRESET=hidden -DCMAKE_VISIBILITY_INLINES_HIDDEN=ON -DFMT_DOC=OFF -DFMT_PEDANTIC=ON -DFMT_WERROR=ON .. && threads=`nproc` && cmake --build . --config Debug --parallel $threads`
- `cd build && ctest -C Debug` — özellikle `format-test` (derlenmiş + header-only + module varyantları) ve `format-impl-test` (bigint/Dragon4 beyaz kutu testleri).
- Yeni `EXPECT_EQ`'ler düzeltme öncesi kırmızı (`0.99999999999999999958e-03`), sonrası yeşil olmalı.

## Risks and open questions

- MSVC'de `long double == double` (`digits == 53`) olduğundan hata ve test orada görünmez; `digits == 64` koruması testi derleyiciye göre atlar (repo standardı). Düzeltme tüm platformlarda derlenir.
- `__float128` ve constexpr double yolları aynı fixup bloğunu kullanır: en kısa dalın koşulu değişmediğinden davranışları korunur, sabit-basamak dalı aynı düzeltmeden yararlanır.