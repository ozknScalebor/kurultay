Şimdi implementasyona geçiyorum. Önce ortamı doğrulayayım (testleri çalıştırabilmek için):

Ortamda pytest yok (kuramam da – bilgisayara müdahale etmem). Bunu düz Python ile doğrulayacağım. Şimdi `src/humanize/time.py`'ye `short` parametresini ekliyorum:

Şimdi `short` hesaplama dalını ekliyorum (uzun biçim koduna dokunmadan):

Eklediğim bloğun bir satırı ruff'ın 88 karakter sınırını aşabilir – düzeltiyorum:

Şimdi testleri ekliyorum. Önce ekleme noktasının tam bağlamına bakayım:

Şimdi doğrulama. pytest kurulu olmadığı için, test tablolarını düz Python ile koşan geçici bir doğrulama betiği yazıyorum (sonunda sileceğim):

Betikte bir hata yaptım (3'lü demetleri 2'li bekleyen yardımcıya verdim) – düzeltiyorum:

İki başarısızlık betiğin kendi hatası: gerçek test dosyasındaki gibi `-test_input`'u string'lerde atlamamışım. Düzeltip tekrar koşuyorum:

Tüm kontroller geçti. Şimdi statik kontroller: satır uzunluğu (ruff E501, limit 88) ve derleme:

Belgeler mkdocstrings ile docstring'den otomatik üretiliyor, ayrıca güncelleme gerekmiyor. Son bir kez tüm diff'i gözden geçireyim:

Diff temiz. Geçici betiği siliyorum ve proje durumunu kontrol ediyorum:

Tamamlandı. Değişiklikler:

**`src/humanize/time.py`** – `naturaldelta`'ya `short: bool = False` parametresi eklendi (`time.py:98`). Varsayılan davranışa hiç dokunulmadı; `short=True` ayrı bir dalda, uzun biçimin birebir aynası olan yuvarlama mantığıyla çalışır:

- Birim kısaltmaları: `s`, `m`, `h`, `d`, `mo` (dakika `m` ile karışmasın diye ay `mo`), `y`, `ms`, `µs`
- `"a moment"` → `"0s"`, `"an hour"` → `"1h"`; kombine: `"1 year, 4 months"` → `"1y, 4mo"`; büyük yıllar: `"1,141 years"` → `"1,141y"` (intcomma korunur)
- Kısa çıktı yerelleştirilmiyor (gettext kataloglarında kısaltmalar yok) – docstring'de belirtildi; docstring'e doctest örnekleri de eklendi (`--doctest-modules` bunları koşar, mkdocstrings belgeleri otomatik günceller)

**`tests/test_time.py`** – mevcut stile uygun 3 yeni test:
- `test_naturaldelta_short` – ~40 durum + negatif girdiler (mevcut `test_naturaldelta` tablosunun kısa karşılıkları, `NaN` dahil)
- `test_naturaldelta_short_nomonths` – `months=False` kombinasyonu
- `test_naturaldelta_short_minimum_unit` – `milliseconds`/`microseconds` × `short` kombinasyonları

**Doğrulama notu:** Bu makinede pytest/ruff/mypy kurulu değil (kurulum yapmadım). Bunun yerine mevcut test tablolarının tamamını + yeni durumları koşan geçici bir betik yazıp çalıştırdım: **tümü geçti** (varsayılan davranışın değişmediğini mevcut tabloların aynısıyla doğruladım), dosyalar derleniyor, 88 karakter sınırı aşılmıyor. Geçici betik silindi; projede yalnız iki dosya değişti. pytest kurulu bir ortamda `python -m pytest tests/test_time.py` ile teyit edebilirsiniz.