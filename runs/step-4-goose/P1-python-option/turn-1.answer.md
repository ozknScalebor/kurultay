Kod yapısını inceleyerek başlayayım.

`intword` fonksiyonunu ve mevcut testleri okuyayım.

Shell `cmd` kullanıyor; `type` ile okuyayım.

`intword` yapısını anladım. Şimdi `__init__.py`, `docs/number.md`, benchmark ve i18n testlerindeki kullanımları kontrol edeyim.

Kullanım noktaları tek pozisyonel argüman kullanıyor; imza değişikliği güvenli. Docstring örnekleri doctest olarak çalışıyor olabilir — yapılandırmayı kontrol edip, yukarı akış (upstream) humanize'da böyle bir özellik varsa tasarımı ona göre hizalamak için hızlı bir arama yapayım.

Doctest'ler `--doctest-modules` ile çalışıyor, yani docstring örneklerim doctest olarak doğrulanacak. Şimdi upstream'de benzer bir özellik var mı diye bakayım.

`uvx` yok; curl ile hızlı bir arama deneyip gerekirse kendi tasarımımla ilerleyeceğim.

Upstream araması sonuç vermedi; net ve kendi kendine yeterli bir tasarımla ilerliyorum. Plan:

- **`_SHORT_UNITS`**: `human_powers` ile aynı sırada kısa sonekler (`K, M, B, T, Qa, Qi, Sx, Sp, Oc, No, Dc` ve googol için `E100`) — çevrilmeden kullanılır.
- **`intword(value, format="%.1f", short=False)`**: `short=True` ise sayı ile sonek boşluksuz bitişik (`1.2M`); `format`, ondalık ayırıcı, negatif önek ve yuvarlama taşma (carry) mantığı aynen korunur. Varsayılan davranış birebir aynı kalır.

Şimdi düzenlemeleri yapıyorum:

Düzenlemeler eşleşmedi — muhtemelen satır sonu (CRLF) farkı. Kontrol edeyim:

Dosya CRLF satır sonlarına sahip; `edit` aracı birebir eşleşme istediği için bir Python yama betiği ile (CRLF korunarak) düzenlemeleri uygulayacağım:

Yamalar uygulandı. Şimdi testleri çalıştırayım (doctest'ler dahil):

pytest kurulu değil; paketi editable kurup pytest'i yükleyeyim:

Kurulum başarısız (hatch-vcs bulunamadı — muhtemelen kısıtlı ağ). Önce pytest'i tek deneyeyim:

Ağ kapalı, pytest kurulamıyor. O halde gerçek test dosyasını çalıştırabilecek minimal bir pytest taklitçi (stub) + doctest doğrulayıcı yazıp testleri böyle koşturacağım:

Tüm kontroller geçti. Temizlik yapıp son durumu göstereyim:

Tamamlandı. Özet:

## Yapılan değişiklikler

**`src/humanize/number.py`** (+40/−3)

1. **`_SHORT_UNITS`** — `human_powers` ile aynı sırada kısa sonekler (bilinçli olarak çevrilmez):
   ```python
   _SHORT_UNITS = (
       "K",  # thousand
       "M",  # million
       "B",  # billion
       "T",  # trillion
       "Qa",  # quadrillion ... "Qi", "Sx", "Sp", "Oc", "No"
       "Dc",  # decillion
       "E100",  # googol (standart kısaltma yok; bilimsel gösterim)
   )
   ```
2. **`intword(value, format="%.1f", short=False)`** — `short=True` olduğunda sonek `_SHORT_UNITS`'ten seçilir ve boşluksuz birleştirilir:
   ```python
   if short:
       unit = _SHORT_UNITS[ordinal]
   else:
       singular, plural = human_powers[ordinal]
       unit = _ngettext(singular, plural, math.ceil(rounded_value))
   ...
   if short:
       return f"{negative_prefix}{number}{unit}"
   return f"{negative_prefix}{number} {unit}"
   ```
   Varsayılan yol birebir aynı: çeviri (`_ngettext`), ondalık ayırıcı, negatif önek ve yuvarlama taşma (carry) mantığı korunur. Docstring'e 3 doctest örneği + `Args` girdisi eklendi.

**`tests/test_number.py`** (+53)
- `test_intword_short_off_by_default`: varsayılanın değişmediğini (`"1.2 million"`) açıkça doğrular.
- `test_intword_short`: 31 durum — tüm sonekler (`1.2M`, `3.4B`, …, `1.0Dc`, `2.0E100`), negatifler (`-1.0M`), özel formatlar (`%.0f`→`1M`), carry durumları (`999500`→`1M`, `999499`→`999K`), `None`/`NaN`/`Inf`.
- `test_intword_powers`: `powers` ↔ `_SHORT_UNITS` uzunluk değişmezliği.
- `test_intword_rounding_rollover`: taşma testi artık kısa modu da kapsıyor (`10**e-1` → `1.0M` vb.) + decillion→googol boşluğu (`1000.0Dc`, `2.0E100`).

## Doğrulama

Ortamda ağ kapalı olduğu için pytest kurulamadı; gerçek `tests/test_number.py`'yı minimal bir pytest taklitçiyle koşturup ek olarak `doctest` (60 örnek) ve satır uzunluğu (≤88) kontrolü yaptım:

```
doctest humanize.number: OK (60 examples)
tests/test_number.py: OK (273 invocations)  ← tümü geçti, incl. test_intword_short
```

## Tasarım kararları

- `short` üçüncü sıradan parametre (projedeki `metric(value, unit, precision)` tarzına uygun); mevcut tüm çağrılar etkilenmedi.
- Sonekler yerelleştirilmez (K/M/B evrensel kabul edilir); sayı kısmı yine de yerel ondalık ayırıcıyı kullanır.
- Googol için standart kısaltma olmadığından `E100` seçildi; 10³³–10¹⁰⁰ arasındaki "boşluk" davranışı (`1000.0Dc` gibi) korunur.

İsterseniz `E100` yerine googol'ün kısa modda `" googol"` olarak kalması veya thousand için `k` (küçük harf) gibi alternatiflere kolayca geçilebilir — tek yapmanız gereken `_SHORT_UNITS`'i güncellemek.