## Finding

Hata `include/fmt/format.h`'ta, `format_float()` → `format_dragon()` zincirindedir; yüzden (digit) tamponunun "ilk basamak sıfır olamaz" sözleşmesinin **uzun double + sabit hassasiyet** yolunda ihlal edilmesi + bunu `_exponential_` çıktı yolunun kabullenmesi kombinasyonudur.

**Çağrı zinciri** (`fmt::format("{:.20e}", ld)` için):
1. `detail::write` — `format.h:3751`; `precision=20`, tip `exp` → `++precision` → **21 anlamlı basamak** (satır 3798-3802).
2. `format_float(convert_float(value), 21, …)` — `format.h:3809`. `long double` için `convert_float` (`format.h:1929-1936`) değeri olduğu gibi bırakır.
3. `format_float` içinde `is_fast_float<long double>` **false** olduğundan (`format.h:891-894`, `sizeof(T) <= sizeof(double)` koşulu) satır 3468'teki dal çalışır: ondalık üstel tahmini `exp = ceil((f.e + bit_uzunluğu − 1) × 0.30103 − 1e-10)` hesaplanır (3476-3478) ve `dragon_flags = dragon::fixup` kurulur (3479); hızlı yolun "ilk basamağı sıfır olmayan" basamak çıkarımı (3480-3719) atlanır.
4. `use_dragon` dalında (3721-3737) `max_precision = 64 + |−73| = 137` → precision 21 kalır → `format_dragon(f, fixup, 21, buf, exp)` (3737).

**Sözleşme ihlali:** `format_dragon` (`format.h:3204`) X = value/10^exp10 için yalnız `0.1 ≤ X < 10` garantiler; **ilk basamak '0' olabilir**. En kısa (shortest) modda `dragon::fixup` bloğu (3256-3266) tam da bu yüzden `value + Δ⁺ ≤ 10^exp10` iken `--exp10` yapıp yuvarlama sınırlarını da ölçekler; sabit (fixed-precision) modda ise bu düzeltme **koşula bağlıdır ve koşul tutmazsa X ∈ [0.1, 1) kalır**. Sabit gösterim yolu `write_fixed` (`format.h:2790`) noktayı `exp = f.exponent + significand_size`'a göre koyduğu için öndeki '0'ı "0.000…" olarak doğal yutar; buna karşılık üstel yol `do_write_float` (`format.h:2855`) normalizasyon varsayar:
- 2861: `int exp = f.exponent + significand_size - 1;` (ilk basamağın ondalık üssü),
- 2883: `write_significand(it, f.significand, significand_size, 1, point)` (nokta **ilk** basamaktan sonra).

**Somut izleme** (`v = 0x83126e978d4fdf3b × 2^-73`; tam olarak `99999999999999999999958.5e-27`; `v + 392/2^73 = 10^-3` ve `is_predecessor_closer=false` iken `Δ⁺ = 492/2^73 < 392/2^73`):
- `exp` tahmini: `e ≈ −3.0103` → `exp = −3` ✓
- fixup tetiklenmez: `numerator + lower` vs `denominator` = `18889465931478580854784 + 1000` → `add_compare(...) + even = 1 > 0` (3257).
- `num_digits=21` → `exp10 -= 20` → −23; basamak döngüsü (3308-3312) X = 0.999999999999999999958… üretir → tampon `"0" + "9"×20`, son basamak 5 artıkla yukarı yuvarlanır (3313-3315) → **buf = `"099999999999999999996"`, exp = −23**.
- `do_write_float`: `exp = −23 + 20 = −3` → çıktı **`"0.99999999999999999996e-03"`** (printf: `9.99999999999999999958e-04`).

İki kusur üst üste biner: (1) öndeki `'0'` ilk anlamlı basamak yuvasını işgal ettiğinden istenen 21 basamağın 20'si gerçek, yuvarlama bir konum erken yapılır (…96 ≠ …58); (2) `exp` bir fazla (−3 ≠ −4). double/float etkilenmez çünkü hızlı yol (3480-3719) her zaman sıfır olmayan ilk basamakla ve kesin `exp` ile üretir. double-double (`digits == 106`) ve `__float128` uzun double'lar da aynı `!is_fast_float` dalına girdiğinden aynı hataya açıktır.

## Goal

`long double` (ve double-double/float128) değerlerde sabit hassasiyetli `{:e}`, `{:f}`, `{:g}` çıktıları printf ile aynı normalize basamakları üretmeli: tampon ilk basamağı sıfır olmayan bir basamakla başlamalı ve `exp` o basamağın ondalık üssü olmalı.

## Steps

1. **`include/fmt/format.h` — `format_dragon()`, `dragon::fixup` bloğu (satır ~3256-3266):** sabit modda (`!shortest`) tamponu normalize et — mevcut koşulu genişlet:
   ```cpp
   if (add_compare(numerator, *upper, denominator) + even <= 0 ||
       (!shortest && compare(numerator, denominator) < 0)) {
     --exp10;
     numerator *= 10;
     if (num_digits < 0) { lower *= 10; if (upper != &lower) *upper *= 10; }
   }
   ```
   Gerekçe: X < 1 iken `--exp10; numerator *= 10` değişmezini (`value == (numerator/denominator) × 10^exp10`, satır 3267) korur, X'i [1,10)'a taşır. shortest moddaki davranış ve yuvarlama sınırı (denominator) değişmez; yarıya-yuvarlama kararları (3313-3315) hâlâ gerçek değer sınırına göre verilir. `dragon::fixed` + `adjust_precision(num_digits, exp10 + 1)` (3265) yeni exp10 ile tutarlıdır: öndeki '0' artık bir basamak harcamaz (bugünün "bir basamak erken yuvarlama"sı tam da buydu). İlk disjungand ikinciyi ima ettiğinden shortest davranışı birebir korunur.
2. **Savunma doğrulaması (opsiyonel, aynı dosya):** `format_float`'ın `use_dragon` dönüşünde `FMT_ASSERT(buf.empty() || buf[0] != '0', "")` — sözleşmenin ileride tekrar kırılmaması için; testlerin ürettiği tampon zaten dönüşte tüketiliyor olduğundan maliyeti sıfıra yakın.
3. **`test/format-test.cc` — `format_test.format_long_double` (satır 1849) veya yeni test:** görevdeki değeri printf ile karşılaştır:
   ```cpp
   if (std::numeric_limits<long double>::digits == 64) {
     auto v = std::ldexp(static_cast<long double>(0x83126e978d4fdf3bULL), -73);
     char buffer[64];
     safe_sprintf(buffer, "%.20Le", v);
     EXPECT_EQ(buffer, fmt::format("{:.20e}", v));  // 9.99999999999999999958e-04
   }
   ```
   Ayrıca 10'un kuvvetlerinin hemen altındaki değerler için hem `e` hem `f` karşılaştırmaları (ör. `std::ldexp(1.0L, -10)` ile `%.20Le`/`%.20Lf`) ve double-double kolu için `is_double_double` koruması (kalıp: satır 1345-1348 ve 1864-1870). Test `format-test.cc`'de kalmalı; `format-impl-test` MSVC+shared'de atlanıyor (proje notları).
4. **Kullanılmayan hiçbir şey kalmıyor:** değişiklik yalnızca koşul genişletmesi; hiçbir fonksiyon/alan boşa çıkmıyor.

## Checks

- `cmake -B build -DFMT_DOC=OFF -DFMT_TEST=OFF && cmake --build build --parallel` (verilen komut).
- `-DFMT_TEST=ON` ile yeniden yapılandırıp en az `ctest --test-dir build -R 'format-test|format-impl-test|xchar-test|enforce-checks-test' --output-on-failure`; zaman varsa tam `ctest`. Header-only/compiled/module derlemeleri ctest varyantları kapsıyor.
- Yeni eklenen `EXPECT_EQ(buffer, fmt::format("{:.20e}", v))` fix öncesi kırmızı, sonrası yeşil olmalı (beklenen dizgi printf çıktısıyla pinlenir: `9.99999999999999999958e-04`).

## Risks and open questions

- Beklenen tam basamak dizgisini testte sabitlemek için fix'in uygulanıp testin bir kez çalıştırılması gerekiyor; ben 9.99999999999999999958e-04'ü tam tamsayı aritmetiğiyle türettim ve görev ifadesindeki printf çıktısıyla örtüşüyor.
- `{:Nf}` (sabit) yolunda aynı öndeki-sıfır değerleri için çıktının printf `%.NLF` ile birebir eşleşmesi adım 3'teki f-testleriyle doğrulanmalı; mevcut `adjust_precision` etkileşimi fix ile aynı yönde (bir basamak kazanımı) çalışıyor ama testle pinlenmeli.