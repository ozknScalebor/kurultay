İyi — şimdi `naturaldelta`'ya `short` parametresini ekleyeceğim. Önce `time.py`'nin başını ve test dosyasının mevcut yapısını görmem lazım (projelerin parametrize/kodlama alışkanlıklarına uymak için).

Devam ediyorum — test dosyasının kalanına bakıp mevcut `test_naturaldelta` tablosunu ve konvansiyonları göreyim.

Şimdi uygulamaya geçiyorum. Plan: `naturaldelta`'ya `short: bool = False` ekleyeceğim (`months`/`minimum_unit` konumları sabit kalacak, `naturaltime` pozisyonel çağrı bozulmasın), kısa sonekler `µs/ms/s/m/h/d/mo/y` olacak, "a moment" → `"0s"`, birleşik biçimler `"1y 4d"` tarzında. Önce docs ve benchmark dosyalarında doğrudan etki olup olmadığını kontrol edeyim.

Docs otomatik (mkdocstrings), benchmark etkilenmez. Şimdi `time.py` düzenlemelerini yapıyorum — önce imza ve docstring:

Şimdi fonksiyon gövdesindeki dalları tek tek düzenliyorum:

Şimdi testleri ekliyorum — mevcut dosyanın parametrize/konvansiyon stiliyle:

Kod tamam. Şimdi doğrulama — bu makinede pytest yok (bellekte kayıtlı), bu yüzden stdlib doctest + AST ile parametrize tablolarını çalıştıran geçici bir doğrulama betiği yazıyorum:

Doctest geçti (33 örnek, 0 hata). Değerlendiriciye `float` builtin'ını ekleyip tekrar çalıştırıyorum:

Tüm kontroller geçti: doctest 33/33, 115 parametrize case. Şimdi satır uzunluğu (ruff 88) kontrolü yapıp geçici betiği siliyorum:

Temiz. Şimdi geçici betiği siliyorum:

Son olarak bellekteki doğrulama notunu güncelleyeyim — `time.py` doctest'inde dateutil gerektiğini eklemek faydalı:

Bellek güncellendi. Referans satırları hızlıca alıp raporu vereyim:

Tamamlandı. `naturaldelta` artık `short=True` ile kompakt çıktı veriyor; varsayılan davranış birebir aynı.

## Yapılan değişiklikler

**`src/humanize/time.py:94`** — `naturaldelta`'ya `short: bool = False` eklendi:
- Parametre `minimum_unit`'den **sonra** yer alıyor; `naturaltime`'ın içerdeki pozisyonel çağrısı (`naturaldelta(delta, months, minimum_unit)`) bozulmadı.
- Sonekler: `µs`, `ms`, `s`, `m`, `h`, `d`, `mo`, `y` (semboller gettext'ten geçmez, yerelleştirilmez — docstring'de belirtildi).
- `a moment` → `"0s"`; yuvarlama terfileri korunur (`59.5 min` → `"1h"`, `364 d` → `"1y"`); birleşik biçimler `"1y 4d"`, `"1y 1mo"`; büyük yıllar `intcomma` ile `"2,739,726y"`.
- Docstring'e `Args` girdisi ve doctest ile koşan 4 yeni örnek eklendi.

**`tests/test_time.py:196-231`** — mevcut konvansiyonlarla 3 parametrize test:
- `test_naturaldelta_short` — 25 durum: tüm birimler, terfiler, `intcomma`, en büyük timedelta, `"NaN"` geçişi ve negatif girdi simetrisi
- `test_naturaldelta_short_minimum_unit` — `ms`/`µs` etkileşimi (`"4ms"`, `"13µs"`)
- `test_naturaldelta_short_nomonths` — `months=False` ile birleşim (`"230d"`, `"1y 35d"`)

## Doğrulama

Bu makinede pytest olmadığı için (bellekte kayıtlı) geçici bir stdlib betiğiyle kontrol ettim, sonra sildim:

- **doctest** (`humanize.time`, dateutil stub'lanarak): **33 örnek, 0 hata**
- **AST ile çekilen parametrize tabloları**: **115 case** — eski tabloların tamamı (`test_naturaldelta`, `_nomonths`, `_non_finite`, `OverflowError`, `naturaltime`) + yeni kısa tablolar **hepsi geçti** → varsayılan yol regresyonsuz
- 88 karakter üstü satır yok; `git diff --stat`: yalnız 2 dosya (+120/−11)

## Yerel doğrulanamayanlar

`pytest`, `ruff`, `mypy` ve i18n testleri (`.mo` kataloğu gerektirir) bu makinede koşulamıyor — CI bunları çalıştıracak. Varsayılan yol, mevcut beklentilerin tümü geçtiği için davranışsal olarak doğrulandı.