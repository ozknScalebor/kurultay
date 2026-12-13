Önce mevcut test yapısını ve ilgili dosyaları inceleyeyim:

Şimdi ortamı kontrol edip uygulamayı yapayım:

İnternet yok (pip proxy 403), pytest kurulamıyor. Bu yüzden testleri pytest formatında yazacağım ama doğrulamayı bağımsız bir Python scripti ile yapacağım. Önce `_version.py` (gitignore'da, build artefaktı) oluşturup `time.py`'yi düzenleyeyim:

Şimdi fonksiyon gövdesindeki dönüş noktalarını kısa mod ile güncelleyeyim:

Şimdi testleri ekleyeyim (tests/test_time.py):

Şimdi doğrulama scriptini yazıp çalıştırayım (mevcut tüm varsayılan davranış vakalarını + yeni short vakalarını içerir):

180 doğrulama geçti. Lint araçlarını kontrol edeyim:

Lint araçları yok (network kapalı). Elle derleme ve satır uzunluğu kontrolü yapayım:

Tamamdır. Değişiklikler:

## `src/humanize/time.py`
- `naturaldelta`'ya `short: bool = False` parametresi eklendi (src/humanize/time.py:110)
- Modül seviyesinde `_SHORT_SUFFIXES` tablosu: `µs, ms, s, m, h, d, mo, y` — dakika `m`, ay `mo` (çakışmayı önlemek için)
- `short=True` örnekler: `0s`, `1s`, `23s`, `1m`, `1h`, `1d`, `1mo`, `1y`, `1y, 4mo`, `1y, 4d`, `1,141y` (intcomma korunur)
- Biçimlendirme `_format_count` yardımcısında toplandı; uzun modda aynı `_ngettext` mesajlarını üretir, böylece **varsayılan davranış birebir aynı** kalır. Yuvarlama mantığı hiç değişmedi.

## `tests/test_time.py`
- `test_naturaldelta_short` — 19 vaka + negatif simetri kontrolü
- `test_naturaldelta_short_nomonths` — `months=False` kombinasyonu
- `test_naturaldelta_short_minimum_unit` — `µs`/`ms` dahil 8 vaka

## Doğrulama
Ağ erişimi olmadığı için pytest kurulamadı; bunun yerine mevcut test dosyasındaki **tüm** varsayılan-davranış vakalarını (nomonths, minimum_unit, non-finite, OverflowError dahil) + yeni short vakalarını çalıştıran bağımsız bir script hazırladım:

- **180/180 assertion geçti** — varsayılan davranış değişmedi, short mod doğru
- `py_compile`, AST parse ve 88-satır sınırı kontrolleri temiz
- ruff/mypy ortamda kurulu değil (kullanılabilir olduğunda `tox -e lint` / `-e mypy` ile tekrar doğrulanmalı)

Not: short son ekleri bilinçli olarak çevrilmedi (birim kısaltmaları dilden bağımsız); dil çevirisi isterseniz sonradan `.po` kataloglarına eklenebilir. `_version.py` dosyasını da test çalıştırması için oluşturdum — `.gitignore`'da olduğu gibi izlenmiyor.