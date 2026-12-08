## Finding
**Kök neden:** `include/fmt/format.h` dosyasında `format_float` fonksiyonu (satır 3447–3749), `long double` gibi `is_fast_float<T>::value == false` olan tipler için **yaklaşık** bir ondalık üs (`exp`) hesaplar ve `dragon::fixup` bayrağını set eder (satır 3468–3479). Bu dal, hızlı-yolun (fast-float) yaptığı **kesin** ilk-segment basamak çıkarma ve yuvarlama mantığını (satır 3511–3532) **atlar**.

`format_dragon` içindeki `fixup` düzeltmesi (satır 3256–3266) `exp10`'u en fazla **bir** azaltır (`if` ile tek seferlik). Test değerinde (`ldexp(0x83126e978d4fdf3bULL, -73) ≈ 9.99999999999999999958e-04`) başlangıçtaki `exp` tahmini gerçek üsten **birden fazla** sapıyor (veya `add_compare` koşulu tetiklenmiyor), bu yüzden `format_dragon` yanlış ondalık üs için basamak üretir ve son basamak yuvarlaması yanlış çıkıyor. `printf("%.20Le")` ise platformun `long double` biçimlendiricisini (genelde `dtoa`/`Dragon4` tam üs hesaplamalı) kullandığı için doğru sonucu verir.

**Hangi dosya/fonksiyon/koşul:**
- Dosya: `include/fmt/format.h`
- Fonksiyon: `format_float` (satır 3447) → `!is_fast_float<Float>()` dalı (satır 3468) → `format_dragon` (satır 3204) içindeki `fixup` bloğu (satır 3256–3266).
- Koşul: `!is_fast_float<long double>::value` (satır 892–893: `sizeof(long double) > sizeof(double)` olduğu için `false` döner).

## Goal
`long double` (ve diğer geniş kayan-nokta tipleri) için `fmt::format("{:.20e}", ...)` gibi hassas ondalık biçimlerde `printf` ile aynı basamakları üretmek.

## Steps
1. **`format_float` içinde `!is_fast_float` dalını düzelt** (satır 3468–3479): hızlı-yoldaki gibi kesin ilk-segment çıkarma mantığını (satır 3511–3532) bu dala da ekle, böylece `exp` başlangıçta doğru hesaplansın ve `fixup` gerek kalmasın.
   - Alternatif (daha küçük değişiklik): `format_dragon` içindeki `fixup` bloğunu (satır 3256–3266) `while` döngüsüne çevir: `while (add_compare(numerator, *upper, denominator) + even <= 0) { --exp10; numerator *= 10; ... }`. Bu, `exp10` yanlışsa tekrarlı düzeltme yapar.

2. **Test ekle**: `test/format-test.cc` içine `long double` için `"{:.20e}"` ve `"{:.20Lf}"` (veya `format("{:.20e}", ldexp(...))`) ile `printf` çıktısıyla karşılaştırma testi ekle (mevcut `long double` testleri satır 1280, 1721, 1748, 1764, 1868 civarında).

3. **Derle ve test et**: Proje doğrulama komutlarıyla (`cmake ... && cmake --build ... && ctest -C Debug`) hem header-only hem de compiled modda geçtiğini doğrula.

## Checks
- `mkdir -p build && cd build && cmake -DCMAKE_BUILD_TYPE=Debug -DCMAKE_CXX_STANDARD=11 -DCMAKE_CXX_VISIBILITY_PRESET=hidden -DCMAKE_VISIBILITY_INLINES_HIDDEN=ON -DFMT_DOC=OFF -DFMT_PEDANTIC=ON -DFMT_WERROR=ON .. && threads=`nproc` && cmake --build . --config Debug --parallel $threads`
- `mkdir -p build && cd build && ctest -C Debug`
- Yeni testin `test/format-test.cc` içinde `TEST(format_test, long_double_precision_20e)` gibi bir isimle eklenmesi ve `EXPECT_EQ(fmt::format(...), printf_baseline)` ile doğrulanması.

## Risks and open questions
- `format_dragon`'ın `fixup` bloğunu `while` yapmak performansı etkileyebilir (nadir durumlarda birden fazla iterasyon). Ancak bu durum çok nadir (üs tahmini 1'den fazla sapmadığı sürece tek iterasyon).
- `is_fast_float` tanımı (satır 892–893) `sizeof(T) <= sizeof(double)` koşulunu kullanır; 128-bit `long double` (`__float128`) için de aynı yol izlenir — fix her iki geniş tip için de çalışmalı.
- Mevcut `long double` testleri (satır 1280, 1721, 1748, 1764, 1868) `digits == 64` koşuluyla korunuyor; yeni test de aynı koruma içinde olmalı.