Mevcut yapıyı netleştirdim. Şimdi `naturaldelta`'ya `short` parametresini ekliyorum — her dalın yuvarlama mantığı tek yerde kalacak, sadece çıktı noktalarında kısa biçim seçilecek:

Şimdi dal dal kısa biçimleri ekliyorum:

Şimdi testleri ekliyorum (`tests/test_time.py`, `test_naturaldelta`'nın hemen ardına):

Şimdi testleri çalıştırıyorum:

pytest yok ve kurmamı yasak; doğrulamayı geçici bir script ile yapacağım (sonra sileceğim):

`_version.py` hatch-vcs tarafından derleme anında üretiliyor, checkout'ta yok. Depoya dokunmadan sys.modules ile stub'layacağım:

Kısa biçim testlerinin tamamı geçti. Doctest'teki 6 hata ortamdan: `dateutil` kurulu değil (mevcut örnek de aynı sebeple düşüyor — benden bağımsız, main'de de düşer). `tr_TR` hatası da bilinen durum: checkout'ta `.mo` yok. Betiği buna göre düzeltip tekrar çalıştırıyorum:

Tüm doğrulamalar geçti. Lint araçlarını kontrol edip yardımcı dosyayı temizliyorum:

Tamamlandı. İki dosya değişti:

## `src/humanize/time.py`
- `naturaldelta`'ya **`short: bool = False`** parametresi eklendi (src/humanize/time.py:101)
- Her dalın **yuvarlama mantığı tek yerde** kaldı; sadece dönüş noktalarında `short` biçimi seçiliyor — varsayılan yol bayt bayt aynı
- Kısa biçimler: `s`, `m`, `h`, `d`, `mo` (ay, dakikayla karışmasın diye), `y`; bileşik: `"1y 4mo"`, `"1y 35d"`; büyük yıllar intcomma ile: `"1,141y"`
- Kısa biçimler bilinçli olarak **çevrilmiyor** (dil-bağımsız); `minimum_unit` ve `months=False` aynen destekleniyor
- Docstring'e parametre + doctest örneği eklendi

## `tests/test_time.py`
- `test_naturaldelta_short`: 27 durum (negatif değerler dahil, mevcut testin kalıbıyla)
- `test_naturaldelta_short_nomonths`
- `test_naturaldelta_short_minimum_unit`: `µs`/`ms` yolları

## Doğrulama
pytest, ruff, mypy bu bilgisayarda kurulu değildi (kurulum yasak olduğu için kurmadım). Onun yerine geçici bir script ile — sonra sildim — şunları doğruladım: 27 short durumu + negatifler, `months=False`, 5 `minimum_unit` durumu, **23 varsayılan-davranış regresyon durumu (hepsi değişmeden geçti)** ve yeni doctest örneklerinin değerleri.

Bilinmesi gerekenler: `dateutil` eksik olduğu için docstring'deki *mevcut* örnek bu ortamda zaten düşüyor (benimkiler bağımsız doğrulandı); `tr_TR` aktif etme ise checkout'ta `.mo` bulunmadığı için yine bilinen `FileNotFoundError` veriyor — kısa biçimler gettext'e hiç girmediği için bu etkilenmez.