`intword` fonksiyonunu bulup inceliyorum.

Şimdi testleri inceliyorum.

Fonksiyonun yapısını gördüm. Şimdi doctest/i18n test kurulumunu kontrol ediyorum.

Kurulumu tam anlamak için pyproject.toml'a bakıyorum.

Kurulum net. Şimdi değişikliği yapıyorum: `human_powers`'a paralel kısa ek dizisi, `intword`'a `short` parametresi ve docstring örnekleri.

Şimdi testleri ekliyorum.

Şimdi doğrulama: önce Python/pytest mevcut mu bakıyorum.

pytest kurulu değil (kurulum yapmam gerektiği için kurmuyorum). Paketi `src`'ten doğrudan yükleyerek doctest ve davranış doğrulaması yapacağım. Önce `__init__.py`'nin import gereksinimlerini kontrol ediyorum.

`_version.py` build-time üretiliyor, paketi kurmadan `humanize` import'u başarısız olur. Geçici bir doğrulama betiği ile `number.py`'yi paketlenmiş halde yükleyip doctest ve davranış kontrollerini çalıştıracağım (betik sonunda sileceğim).

Tüm doctestler (61) ve davranış kontrolleri geçti. Geçici betiği siliyor ve projenin nihai durumunu kontrol ediyorum.

Tamamlandı. Yapılan değişiklikler:

**`src/humanize/number.py`**
- `human_powers`'a paralel yeni `human_powers_short` dizisi eklendi: binlikten desilyona kadar `K, M, B, T, Qa, Qi, Sx, Sp, Oc, No, Dc` (googol için standart bir kısaltma olmadığından o kademede tam kelime kullanılıyor).
- `intword()` yeni `short: bool = False` parametresi aldı. `short=True` iken çıktı `"1.2M"`, `"3.4B"` gibi olur; araya boşluk konmaz. Varsayılan davranış birebir aynı: aynı işaret öneki, aynı `%format` yuvarlama, aynı taşıma mantığı (`999999` → `1.0M` / uzun biçimde `1.0 million`), aynı ondalık ayırıcı (`decimal_separator()`, yani fr_FR gibi yerel ayarlarda `1,2M` olur). Kısa ekler çevrilemez sabit kısaltmalar olduğu için yeni `.po` dizesi gerekmedi.
- Docstring'e `short` açıklaması ve 4 yeni doctest örneği eklendi (doctest olarak da çalışır).

**`tests/test_number.py`**
- `test_intword_short` eklendi: 33 durum — tüm kademeler, negatifler, yuvarlama taşıması, `%.0f`/`%.2f` biçimleri, NaN/±Inf/`None` ve googol'un kısa modda bile tam kelime kalması.

**Doğrulama:** Ortamda pytest kurulu değildi; kurulum yapmam gerektiği için kurmadım. Onun yerine `src` doğrudan yüklenerek:
- `doctest` ile `number.py`'deki 61 örnek: 0 hata,
- varsayılan davranışın değişmediğini ve short modunun tüm kademelerini ve taşıma/yuvarlama uçlarını kontrol eden doğrudan iddialar: hepsi geçti.
Geçici doğrulama betiği silindi; projede yalnızca istenen iki dosya değişti (`git status` temiz).

Not: pytest kurulu olduğunda `pytest tests/test_number.py -k intword` ile de teyit edilebilir; i18n testleri içinse `tox -e compile-translations` ile `.mo` üretimi gerekiyor.