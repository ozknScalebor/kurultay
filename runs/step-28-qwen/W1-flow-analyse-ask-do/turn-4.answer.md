`short` parametresini ekleyeceğim. Önce `time.py`'nin başını (importlar, `Unit`) ve mevcut test stillerini okuyayım; ayrıca `docs/time.md`'nin belgeleme şekline bakayım.

Mevcut `naturaldelta` testlerinin biçimini görmek için test dosyasının ilgili bölümlerini okuyayım.

Minimum_unit testlerinin yazım biçimine de bakayım (kısa testleri ona göre yazacağım).

Stil netleşti. Şimdi değişiklikleri uyguluyorum: önce `time.py` içinde modül seviyesinde kısaltma sözlüğü, imzaya `short` parametresi, docstring güncellemesi ve gövdede `short=True` iken `_`/`_ngettext`'i kısaltmalara yönlendiren yerel köprüler (böylece gövde mantığı ve varsayılan davranış birebir aynı kalıyor).

Şimdi gövdedeki köprü: `short=True` iken `_` ve `_ngettext` kısaltma sözlüğüne yönlendirilir; gövdenin geri kalanı dokunulmadan kalır.

Kaynak tarafı tamam. Şimdi testleri ekliyorum — mevcut dosyanın parametrize stilinde, `test_naturaldelta_minimum_unit_explicit`'in ardına:

Şimdi doğrulama: pytest kurulu olmadığı için geçici bir stub-paket betiğiyle (memory'deki yöntem) hem varsayılan davranışın değişmediğini hem `short` çıktılarını hem de docstring doctest'lerini çalıştıracağım.

Doğrulama tam da kurduğum için işe yaradı: köprü yaklaşımı `UnboundLocalError` verdi — `if short:` içinde `def _` yapmak, isimleri **fonksiyonun tamamında** local yapar ve `short=False` yolunda atanmamış kalır. Düzeltiyorum: modül seviyesinde kısa fonksiyonlar + bir dispatch sözlüğü, gövdede tek satır bağlama (`_, _ngettext = _TRANSLATORS[short]`) — her iki yolda da isimler daima bağlı.

Tüm kontroller geçti. Doctest'teki 5 hata, **değişiklikten önce de var olan** `dateutil` bağımlı örneğin bu makinede kurulu olmamasından (5'i de o bloktan); benim eklediğim 3 doctest örneği geçti. Son bir kez bütün diff'i gözden geçireyim:

Diff temiz. Geçici doğrulama betiğini silip bitiriyorum:

Tamamlandı. Özet:

## Yapılan değişiklikler

**`src/humanize/time.py`**
- `naturaldelta(..., short: bool = False)` — parametre en sona eklendi, mevcut konumsal çağrılar (`naturaldelta(delta, False, "seconds")`) bozulmaz.
- Modül seviyesinde `_SHORT_UNITS` sözlüğü: `naturaldelta`'nın kullandığı her msgid'nin kısaltması — `0s, 1s, m, h, d, mo, y`, birleşikler `1y, 4d` / `1y, 1mo`, `ms`, `µs`. Yıl büyük sayılarda `intcomma` korunur: `1,141y`.
- `_short_gettext` / `_short_ngettext` + `_TRANSLATORS` dispatch sözlüğü; gövdede tek satır: `_, _ngettext = _TRANSLATORS[short]` — böylece **gövde mantığına hiç dokunulmadı**, varsayılan yol birebir aynı çeviri çağrılarını yapıyor.
- Docstring'e `short` açıklaması + 3 doctest örneği eklendi (projenin pytest'i doctest'leri de çalıştırıyor).

**`tests/test_time.py`** — mevcut dosyanın parametrize stiliyle 3 test: `test_naturaldelta_short` (18 durum × pozitif/negatif), `test_naturaldelta_short_minimum_unit` (5 durum), `test_naturaldelta_short_no_months`.

## Doğrulama (pytest olmadığı için stub-paket betiğiyle — betik silindi)

- **Varsayılan davranış değişmedi:** README ve mevcut testlerden 20 vaka + `months=False` + `naturaltime` + `inf`/`nan`/`"NaN"` hepsi eski çıktıları verdi; imza `short=False` varsayılanıyla doğru.
- **`short=True`:** `3h`, `2m`, `1s`, `1d`, `1mo`, `1y, 1mo`, `4ms`, `4µs`, `1,141y`… 24 vaka geçti.
- Docstring doctest'lerim geçti; raporlanan 5 doctest hatası **değişiklikten önce de var olan** `dateutil` bağımlı örneğin bu makinede kurulu olmamasından (CI'da sorun yok).

## Dürüstlük notu

İlk köprü denemesi (`if short:` içinde local `def _`) doğrulama betiğinde `UnboundLocalError` verdi — Python ismi tüm fonksiyon kapsamında local yapıyor. Modül seviyeli `_TRANSLATORS` + koşulsuz atama ile düzelttim; bu yüzden doğrulamayı mutlaka çalıştırmak doğru kararmış.

## Tasarım kararı (bilmeniz için)

Kısaltmalar **bilinçli olarak çevrilmiyor** (docstring'de ve kodda belgelendi): `tr_TR` aktifken bile `short=True` → `"3m"` verir, `"3dk"` değil. Bu 37 yerel ayar dosyasına dokunmamayı sağlıyor; isterseniz ileride yerelleştirilebilir kısaltmalar eklenebilir.

Bu makinede pytest kurulu olmadığından repo testlerini burada çalıştıramadım; sizde `pytest tests/test_time.py -k short` (tercihen tam suit) çalıştırıp onaylayabilirsiniz. `naturaltime`'a `short` aktarımı isterseniz ayrıca ekleyebilirim.