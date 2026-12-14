`naturaldelta`'ya `short` parametresi ekleyeceğim. Önce planımı netleştirmek için dosyaların kalan kısımlarını okuyup, ortamda test koşabilitesi var mı kontrol edeyim ve **düzenlemeden önce** mevcut davranışın anlık görüntüsünü (regression referansı) alayım.

**Plan:**
1. `time.py`'nin başını (import'lar), `naturaltime`'ı ve `tests/test_time.py`'nin ilgili bölümlerini oku
2. `pytest`/`ruff` kurulu mu bak; mevcut `naturaldelta` çıktılarını %TEMP'e anlık görüntüle (varsayılan davranışın değişmediğini kanıtlamak için)
3. `short: bool = False` parametresini ekle (imzanın sonuna — geriye dönük uyum), kısa biçim mantığını ayrı bir iç yardımcıya koy; varsayılan yol **hiç dokunulmadan** aynı kalsın
4. `tests/test_time.py`'ye mevcut test tarzında testler ekle
5. Doğrula: anlık görüntü karşılaştırması + yeni test beklentilerini canlı çalıştır + mümkünse gerçek pytest

`pytest`/`ruff` kurulu değil (offline ortam) — doğrulamayı canlı betiklerle yapacağım; `nd_before.txt` referansı alındı (57 satır). Test dosyasının stilini gördüm (CSV-string parametrize, negatif giriş kontrolü). Şimdi test ekleme noktamı ve CI'nin README doctest'lerini çalıştırıp çalıştırmadığını kontrol edeyim:

`test.yml`'de kritik bir iş tespit ettim: **"translations" job'u** `scripts/update-translations.sh` çalıştırıp locale dosyalarında diff olmadığını kontrol ediyor. Bu yüzden kısa birim simgelerini gettext ile işaretlemeyeceğim (37 `.po` dosyasını offline'da güncelleyemem, CI kırılırdı) — semboller dilden bağımsız kısaltmalar olacak. Kararımı teyit için betiği okuyup yamaları uygulayayım:

Betiğin doğruladığı gibi yalnızca `_`, `N_`, `_ngettext` ile işaretli dizeler `.pot`'a giriyor — düz simgeler katalogları etkilemiyor, CI güvenli. İlk yama uygulandı. Şimdi yardımcı fonksiyonu ve birim tablosunu ekleyeyim:

Şimdi testleri ekleyeyim (`test_naturaldelta_too_large_value_raises` sonrasına, mevcut CSV-parametrize stiliyle) ve README örneğini:

Yamalar uygulandı. Şimdi kapsamlı doğrulama: (1) varsayılan davranışın düzenleme öncesi anlık görüntüyle birebir aynı olduğunu karşılaştır, (2) tüm yeni test beklentilerini canlı çalıştır:

Regresyon **temiz** (57 satır birebir aynı) ve tüm `short` beklentileri geçti. Tek "FAIL" benim doğrulama betiğimdeki beklenti hatasıydı: `naturaldelta(400 gün, months=True)` mevcut davranışa göre `'1 year, 1 month'` döndürür (test dosyasındaki mevcut satır 122 bunu zaten teyit ediyor — `'1 year, 35 days'` çıktısı `months=False` içindir). Yani kod doğru, pozisyonel çağrı uyumluluğu da sağlam. Son kontroller — sözdizimi derlemesi, satır uzunlukları ve diff özeti:

Diff tam olarak istendiği gibi: **3 dosya, 202 ekleme, 0 silme** (mevcut hiçbir satır değişmedi — metin düzeyinde bile varsayılan davranışa dokunulmadığının kanıtı). Satır uzunluğu kontrolünü düzeltip değişen bölgeleri görsel olarak teyit edeyim:

Tek bir satır 90 karakter (ruff'un 88 sınırını aşıyor — time.py:183). Düzeltiyorum:

Son doğrulama turu: satır uzunluğu, derleme, regresyon karşılaştırması ve etkilenen yolu (num_months > 1) yeniden test et:

Tüm doğrulamalar geçti. İşte tamamlanan iş:

## Yapılan değişiklikler (3 dosya, 202 ekleme, **0 silme**)

### `src/humanize/time.py`
- **`naturaldelta`'ya `short: bool = False` parametresi** eklendi — imzanın sonuna, dolayısıyla `naturaltime`'ın `naturaldelta(delta, months, minimum_unit)` pozisyonel çağrısı dahil geriye dönük uyum tam.
- **`_SHORT_UNITS` tablosu**: `us`, `ms`, `s`, `m`, `h`, `d`, `mo` (ayrakla: dakika `m`, ay `mo`), `y`.
- **`_naturaldelta_short` iç yardımcısı**: `naturaldelta` ile **birebir aynı yuvarlama mantığını** yansıtır (en yakın birime yuvarlama — ties-to-even, 30.5 günlük ay hesabı, `1 year, %d days` bileşikleri) — sadece çıktı biçimi kısa:
  - `'a moment'` → `'0s'`, `'a second'` → `'1s'`, `'an hour'` → `'1h'`, `'a year'` → `'1y'`
  - `'2 minutes'` → `'2m'`, `'1 year, 4 months'` → `'1y, 4mo'`
  - `'1,141 years'` → `'1,141y'` (`intcomma` korunur)
- `short` dalı, `abs()` sonrası ve uzun mantıktan **önce** konumlandı; NaN/`inf`/çevrilemeyen değerlerin değişmeden döndürülmesi ve `minimum_unit` doğrulaması (`ValueError`) kısa mod için de geçerli.
- Docstring'e `short` açıklaması + pycon örnekleri eklendi (API dokümanına otomatik yansır).

### `tests/test_time.py` — 4 yeni test (mevcut CSV-parametrize stiliyle)
- **`test_naturaldelta_short`** — 28 senaryo: saniye/dakika/saat/gün/ay/yıl sınırları, yuvarlama kenarları (`3599s → '1h'`, `23h50m50s → '1d'`), bileşikler, `'1,141y'`, en büyük timedelta (`'2,739,726y'`)
- **`test_naturaldelta_short_nomonths`** — `months=False` birleşimi (`400 gün → '1y, 35d'`)
- **`test_naturaldelta_short_minimum_unit`** — `4ms`, `4us`, `0s` davranışı
- **`test_naturaldelta_short_default_off`** — varsayılan çıktının korunduğu garantisi
- **`test_naturaldelta_short_invalid_minimum_unit`** — `short=True` ile bile `ValueError`

### `README.md`
- Kullanım bölümüne tek satırlık örnek: `naturaldelta(dt.timedelta(hours=3), short=True)` → `'3h'`

## Doğrulama sonuçları

| Kontrol | Sonuç |
|---|---|
| **Varsayılan davranış** — düzenleme öncesi aldığım 57 senaryoluk anlık görüntüyle sonrası karşılaştırma | ✅ **Birebir aynı** (diff'in 0 silme olması da bunu metin düzeyinde teyit ediyor) |
| Tüm yeni test beklentileri canlı çalıştırma | ✅ geçti (negatif girişler, NaN/inf/`"abc"` passthrough, `OverflowError`, pozisyonel çağrı dahil) |
| `py_compile` + ruff 88 karakter satır sınırı | ✅ temiz |

## Bilmeniz gereken notlar

1. **pytest bu ortamda kurulu değil** (offline), gerçek koşuyu CI yapacak. Bu yüzden test beklentilerinin tamamını işlevi canlı çağırarak doğruladım; stil mevcut `test_time.py` ile aynı.
2. **Kısa birim simgeleri gettext'e bağlanmadı (bilinçli):** CI'daki "translations" job'u (`xgettext` + `msgmerge`) katalog güncelliğini denetliyor; yeni `msgid` eklemek 37 `.po` dosyasının güncellenmesini zorunlu kılacaktı. Simgeler dil-bağımsız kısaltmalar olduğundan sorun değil; ileride çevrilebilir olması istenirse `N_` ile işaretleyip `scripts/update-translations.sh` koşmak yeterli.
3. Kullanım: `humanize.naturaldelta(dt.timedelta(hours=3), short=True)` → `'3h'`; varsayılan `short=False` her yerde eski davranış.