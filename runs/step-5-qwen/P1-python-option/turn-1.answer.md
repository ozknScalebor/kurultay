intword fonksiyonunu inceleyip `short` parametresini ekleyeceğim. Önce kaynak kodu okuyayım.

Şimdi test dosyasını inceleyeyim.

Fonksiyon ve test yapısını gördüm. Şimdi docs ve proje yapısında `intword` ile ilgili başka referans var mı bakayım.

Docs otomatik oluşturuluyor (mkdocstrings), yani docstring güncellemesi yeterli. Doctest çalıştırılıp çalıştırılmadığını konfigürasyondan kontrol edeyim.

Şimdi projeye uygun şekilde `short` parametresini ekleyeceğim. Önce README'de `intword` örneği var mı diye bakayım:

Tüm bağlam elimde. Şimdi `number.py` içinde `short` parametresini uygulayacağım.

Şimdi fonksiyon gövdesini güncelleyeyim:

Kaynak kodu güncellendi. Şimdi testleri ekleyeceğim — önce `test_intword_powers`'ı genişletip sonra `short=True` için parametrize test ekleyeceğim:

Şimdi yuvarlama taşması (rollover) davranışının `short=True` ile de doğru çalıştığını doğrulayan testi ekleyeyim:

Kod değişiklikleri tamam. Şimdi doğrulama yapayım — önce Python/pytest ortamını kontrol edeyim:

Global Python'da pytest yok. Projede bir venv olup olmadığına bakayım:

Venv yok. `humanize` paketinin sürüm dosyası build sırasında üretiliyor; `__init__.py`'nin sürümü nasıl aldığına bakayım:

`_version.py` build sırasında üretiliyor. .gitignore'a bakıp paketi projenin kendi dokümanındaki gibi editable kurayım:

PyPI'a erişim yok (proxy 403). pytest'i kuramıyorum; bu yüzden doğrulamayı stdlib ile yapacağım. Önce sistemde başka Python kurulumları var mı bakayım:

Pytest hiçbir kurulumda yok ve PyPI'a çıkılamıyor. Doğrulamayı stdlib ile yapacağım: doctest'leri çalıştırıp, test dosyasındaki beklentileri birebir replay eden bir script kullanacağım. Önce gitignore'lu, normalde build sırasında üretilen `_version.py`'ı oluşturayım:

Tüm kontroller geçti: 62 doctest, 44 varsayılan davranış vakası, 35 kısa biçim vakası, rollover testleri ve gettext bypass kontrolü — 0 hata. Son olarak değişen kodu gözden geçireyim:

Kod temiz görünüyor. Git diff ile tüm değişiklik setini son bir kez kontrol edeyim:

Diff tam olarak hedeflenen iki dosyayı kapsıyor. Geçici doğrulama dosyalarını temizleyeyim (`_version.py` normalde build sırasında üretilen gitignore'lu bir dosya; depoyu bulduğum hâline geri getiriyorum):

Tamamlandı. `intword` fonksiyonuna `short` parametresi eklendi, varsayılan davranış değişmedi.

## Değişiklikler

**`src/humanize/number.py`**
- `intword(value, format="%.1f", short=False)` — yeni `short` parametresi (varsayılan `False`, imza geriye dönük uyumlu)
- `human_powers`'a paralel `short_powers` demeti eklendi: `K, M, B, T, Qa, Qi, Sx, Sp, Oc, No, Dc, Gg` (googol için kabul görmüş bir kısaltma olmadığından `Gg` seçildi)
- Gövdede 3 satırlık dal: `short=True` ise boşluksuz ek döner (`-1.2M`), değilse mevcut çevrilmiş tam biçim aynen kullanılır. Negatif sayı, `format` etkileşimi, yuvarlama taşması (carry) ve NaN/Inf yolları paylaşılır
- Docstring'e `short` açıklaması ve 5 doctest örneği eklendi (README/docs otomatik üretildiğinden dokümantasyon da kapsanıyor)

**`tests/test_number.py`**
- `test_intword_short`: 35 satırlık parametrize test — binlik→googol, negatifler, `format` kombinasyonları, `None`/`NaN`/`±Inf`
- `test_intword_short_rounding_rollover`: `10**e - 1` değerlerinin `short=True` ile bir üst birime taşınmasını doğrular (mevcut uzun biçim testinin aynası)
- `test_intword_powers`: `len(short_powers) == len(powers)` değişmezini de kontrol eder

Örnek çıktı: `intword(1_200_000, short=True)` → `'1.2M'`, `intword(3_400_000_000, short=True)` → `'3.4B'`, `intword("1234000", "%0.3f", short=True)` → `'1.234M'`

## Doğrulama

pytest kurulamadı (PyPI proxy'den 403 dönüyor), bu yüzden stdlib ile doğruladım:
- `doctest.testmod(number)`: **62 doctest, 0 hata** (projenin `--doctest-modules` ayarının karşılığı)
- Mevcut `test_intword` satırlarının tamamı (44 vaka) **birebir geçti** → varsayılan davranış değişmedi
- Yeni short vakalarının tamamı (35 + rollover döngüleri) geçti
- Ek kontrol: `short=True` iken `_ngettext` çağrılmıyor (çeviri katmanı bypass), varsayılan yol hâlâ çeviriye giriyor

**Not:** PyPI erişilemediğinden `pytest`/`ruff`/`mypy` çalıştırılamadı; yukarıdaki doğrulama pytest'in çalıştıracağı aynı assert'lerin birebir replay'iyle yapıldı. Doğrulama için geçici olarak oluşturduğum gitignore'lu `src/humanize/_version.py` ve temp script silindi; depoda yalnızca iki hedef dosya değişti.