`intword` fonksiyonunu ve ilgili testleri inceleyip `short` parametresini ekleyeceğim. Önce kaynak koda bakıyorum.

Kaynağı gördüm. Şimdi mevcut testlere bakıyorum.

Fonksiyon yapısını anladım. Şimdi test/doctest altyapısını ve `__init__.py`'yi kontrol ediyorum.

Doctest'ler `--doctest-modules` ile çalışıyor — docstring örnekleri birebir doğru olmalı. Şimdi tox.ini, docs ve README'ye bakıyorum.

Tüm bağlam net. Şimdi `number.py`'ye `short` parametresini ekliyorum. Önce kısa sonek tablosunu ve fonksiyonu güncelleyeceğim.

Şimdi fonksiyonun imzasını, docstring'ini ve gövdesini güncelliyorum:

Şimdi testleri ekliyorum — önce `test_intword_powers`'a sonek tablosu uzunluk kontrolü:

Varsayılan davranışın korunmasını açıkça test etmek için mevcut tabloya `short=False` satırları ve ardından yeni `test_intword_short` testini ekliyorum:

README'deki kullanım bölümüne de bir kısa biçim örneği ekliyorum:

Şimdi doğrulama: pytest'i çalıştırıyorum.

pytest bu ortamda yüklü değil (ve bilgisayara paket kurmamam gerekiyor). Önce başka bir Python ortamı var mı bakıyorum; yoksa stdlib `doctest` ile doğrulayacağım.

Ortamdaki hiçbir Python'da pytest yok; paket kurmak da izinli değil. Bu yüzden doğrulamayı stdlib ile yapacağım: (1) docstring doctest'lerini `doctest` ile, (2) test tablolarını AST ile gerçek test verilerini okuyup çalıştıran geçici bir betikle.

Paket, build sırasında üretilen `_version.py` modülünü arıyor. Geçici betiğe sahte bir `_version` modülü ekleyerek aşıyorum:

Tablolarım `10**6 - 1` gibi ifadeler içeriyor; `literal_eval` bunları çözemez. Geçici betiğe küçük bir sabit-ifade değerlendirici ekliyorum:

`math.nan`/`math.inf` gibi öznitelikleri de destekleyecek şekilde genişletiyorum:

Tüm kontroller geçti: 87 tablo durumu + README örneği + 62 doctest. Geçici betiği silip değişiklik özetine bakıyorum:

Tamamlandı. `intword` artık `short=True` ile kısa biçim üretiyor; varsayılan davranış aynı kaldı.

## Değişiklikler

**`src/humanize/number.py`**
- `human_powers` ile indeks hizalı yeni `short_human_powers` tablosu: `K, M, B, T, Qa, Qi, Sx, Sp, Oc, No, Dc`; googol için standart kısa sonek olmadığından uzun biçim korunuyor (`"1.0 googol"`).
- `intword(value, format="%.1f", short=False)` — `short=True` iken sayı ile sonek arasında boşluk yok: `intword(1_200_000, short=True)` → `"1.2M"`, `intword(1_500_000_000_000, "%.0f", short=True)` → `"2T"`.
- Yuvarlama taşıma (ör. `999999` → `"1.0M"`) ve yerelleştirilmiş ondalık ayırıcı kısa biçimde de geçerli; sonekler çevrilmiyor (docstring'de belirtildi).

**`tests/test_number.py`**
- Yeni `test_intword_short` tablosu (43 durum): tüm sonekler, negatifler, `None`/`NaN`/`Inf`, `%.0f`–`%.3f` biçimleri ve taşma sınırı değerleri.
- Mevcut `test_intword` tablosuna açık `short=False` satırları eklendi (varsayılanın değişmediğini sabitler).
- `test_intword_powers` artık üç tablonun uzunluk uyumunu da doğruluyor.

**`README.md`** — kullanım bölümüne `humanize.intword(123455913, short=True)` → `'123.5M'` örneği eklendi.

## Doğrulama

pytest bu makinedeki hiçbir Python'da yüklü değil (ve kurulum yapmama izin yok), bu yüzden stdlib ile doğruladım:
- `number.py` doctest'leri: `TestResults(failed=0, attempted=62)` — yeni örnekler dahil.
- `tests/test_number.py`'deki gerçek parametrize verileri AST ile çekilip çalıştırıldı: **87/87 durum geçti** + README örneği + uzunluk kontrolleri.
- Çalıştıramadıklarım: `test_i18n.py` locale testleri (babel ile derlenmiş `.mo` gerektirir) — ama bunlar yalnızca varsayılan yolu kullanıyor, değişiklikten etkilenmez. CI'da `pytest` + `mypy` + `ruff` yine de çalışmalı; geçici doğrulama betiğimi sildim, projede yalnızca istenen üç dosya değişti.

Tasarım tercihi: sonek şeması yaygın kısa gösterime (K/M/B/T; quadrillion sonrası Qa/Qi/Sx/Sp/Oc/No/Dc) dayanıyor. Soneklerin çevrilebilir olması (ör. Türkçe "B/bin") istenirse `.po` kataloglarına ekleme gerekir — söylemeniz yeterli.