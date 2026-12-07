## Finding (kök neden)

**Dosya:** `include/fmt/format.h` — **fonksiyon:** `fmt::detail::format_dragon` (`format.h:3204`), **hatalı koşul:** fixup bloğu `format.h:3256-3264`:

```cpp
if ((flags & dragon::fixup) != 0) {
  if (add_compare(numerator, *upper, denominator) + even <= 0) {  // ← sorun burada
    --exp10;
    numerator *= 10;
    ...
```

Bu koşul üs normalizasyonunu yalnızca `değer + ulp/2 ≤ 10^exp10` ise ateşler; yani **yuvarlama aralığını** yok sayıp **değerin kendisini** yok sayar. Sabit basamaklı (precision'lı) üretimde doğru kriter `numerator < denominator` (değer < 10^exp10) olmalıdır.

**Tetikleyen zincir** (`fmt::format("{:.20e}", ld)` için, `ld = 0x83126e978d4fdf3b × 2^-73 ≈ 9.99999999999999999958e-04`):
1. `detail::write` (`format.h:3753`) `e` tipi için precision=21 yapıp `format_float` çağırır (`format.h:3798-3814`).
2. `long double` için `is_fast_float` false (`format.h:891-894`, `sizeof(T) <= sizeof(double)` koşulu) → Dragon4 yedek yolu (`format.h:3468-3479`), `dragon_flags = dragon::fixup`, üs tahmini **exp10 = −3** (`format.h:3476-3478`).
3. `basic_fp<uint128_t>::assign` doğru çalışır: f = 0x83126e978d4fdf3b, e = −73 (x87'de açık tamsayı biti: `if (!has_implicit_bit) ++e`, `format.h:1876`). Burada hata yok.
4. `format_dragon` kurulumunda `numerator/denominator = value × 10³ = 0.9999999999999999999584909…` < 1. Değer, 10⁻³'ün **yarım ulp içindeki** en yakın temsil edilebilir sayısıdır (10⁻³ − v ≈ 4.15e−23 < ulp/2 ≈ 5.29e−23) → `add_compare(numerator, *upper, denominator) + even <= 0` **false** → `--exp10; numerator *= 10` normalizasyonu atlanır.
5. Basamak üretimi (`format.h:3297-3312`) `floor(0.99999… × 10²¹)` ile başlar: **öndeki '0'**, ve son basamak 10 kat kaba ızgarada yuvarlanır → `09999999999999999996`, exp10 = −23.
6. `write`'ta `alt` açık olduğundan sondaki sıfır silme (`format.h:3739-3747`) devre dışı; `do_write_float` çıktıyı verir: fmt **`0.99999999999999999996e-03`**, printf ise **`9.99999999999999999958e-04`**. Yalnızca biçim değil, bir basamak da kalıcı kayıp (yuvarlama yanlış ızgarada).

Neden bugüne kadar görünmedi: `{}` (precision 6) yolunda aynı hata oluşur ama sondaki sıfırların silinmesi çıktıyı `1e-03` olarak kendiliğinden düzeltir; hata yalnızca 9-kuyruğu bitince (yüksek precision, `f`, `e`) görünür.

## Goal

`{:.Ne}` / `{:.Nf}` için `long double` (ve tüm `!is_fast_float` yolu: `__float128`, quad, constexpr) çıktısının printf ile aynı, normalize edilmiş ve doğru yuvarlanmış basamakları vermesi.

## Steps

1. **`include/fmt/format.h`, `format_dragon` (3256-3264):** fixup ateşleme kriterini temsil moduna göre ayır — en kısa temsil (`num_digits < 0`) için mevcut aralık-tabanlı koşul aynen korunur (`1e-03` çıktısı değişmez); sabit basamak için `compare(numerator, denominator) < 0` kullanılır. `compare` sınıfta zaten var (`format.h:3084`). Sonraki `adjust_precision(num_digits, exp10 + 1)` (3265) ve kurulum/döngü aynen kalır; invariant `value == numerator/denominator × 10^exp10` korunur çünkü `--exp10` ile birlikte `numerator *= 10` yapılıyor.
2. **`format_float`'a dokunma:** dragon çağrısı sonrası öndeki '0'ı silmek (`format.h:3739` bölgesi) hatalıdır — o noktada son basamak zaten kaba ızgarada yuvarlanmış (`…996` vs doğru `…958`); düzeltme basamak üretiminden önce yapılmalı.
3. **Test, `test/format-test.cc`** (`format_long_double` 1849 veya `high_precision_long_double` 1344 yanına): `EXPECT_EQ(fmt::format("{:.20e}", std::ldexp(static_cast<long double>(0x83126e978d4fdf3bULL), -73)), "9.99999999999999999958e-04");` ve `{}` → `"1e-03"` (kısa devre davranışı korunduğunun regresyonu).

## Checks

- `mkdir -p build && cd build && cmake -DCMAKE_BUILD_TYPE=Debug -DCMAKE_CXX_STANDARD=11 -DFMT_PEDANTIC=ON -DFMT_WERROR=ON .. && cmake --build . --parallel` ardından `ctest -C Debug` (bu ortamda derleyici/çalıştırma aracı olmadığından koşulamadı; uygulanınca koşulmalı).
- Probe: `fmt::detail::format_float(v, 21, fmt::detail::format_specs(), false, buf)` sonrası `buf = "999999999999999999958"`, dönüş = −24; `"{:.20e}"` = `9.99999999999999999958e-04`; mevcut dragon testleri (`write_dragon_even` vb.) ve double/float yolları değişmemeli.

## Risks and open questions

- Derleme/çalıştırma bu ortamda yapılamadı; fmt'nin bugünkü tam çıktısı (`0.99999999999999999996e-03`) ve düzeltilmiş çıktı adım adım aritmetik olarak çıkarıldı (her ara değer somut sayılarla sabitlendi) ama makinede onaylanmadı — 3. adımdaki test bunu kalıcı sabitler.
- Kusurun upstream fmt 12.2.2'de mi yoksa bu depoya bilinçli eklenmiş bir mutasyon mu olduğu ayrılamadı; her iki durumda da kök neden ve düzeltme aynıdır.