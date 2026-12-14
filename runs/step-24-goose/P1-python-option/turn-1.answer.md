Şimdi `intword` fonksiyonunu inceleyeyim:

Şimdi mevcut testleri inceleyeyim:

Fonksiyon ve test yapısını anladım. Şimdi dokümantasyon ve test yapılandırmasını kontrol edeyim:

Yapı net. pytest `--doctest-modules` ile çalışıyor, yani docstring örnekleri de test ediliyor. Şimdi `intword` fonksiyonuna `short` parametresini ekliyorum.

**1. İmza ve docstring güncellemesi:**

Eşleşme olmadı; dosyanın tam içeriğini satır numaralarıyla okuyayım:

Parça parça düzenleyeyim. Önce imza satırı:

Tek satırlık bir düzenleme deneyeyim (satır sonu karakterleri sorun olabilir):

İyi, tek satır çalışıyor. Çok satırlı eklemeleri tek satırlık çapalarla yapayım:

O düzenleme hatalıydı (fazladan boş satır eklemiş olabilir), kontrol edeyim:

Çok satırlı eşleşme satır sonu karakterlerinden kaynaklanıyor olabilir. Dosyanın satır sonlarını kontrol edeyim:

Python ile kontrol edeyim:

Dosya CRLF satır sonları kullanıyor (benim yanlış düzenlemem 1 LF satırı eklemiş). Bundan sonra çok satırlı düzenlemelerde `\r\n` kullanacağım — böylece hem eşleşme çalışır hem dosya biçimi korunur. Şimdi tüm düzenlemeleri yapıyorum:

Çok satırlı `edit` bu dosyada güvenilir değil (CRLF). Dosyanın kodlamasını ve satır sonlarını bayt düzeyinde koruyan bir Python betiğiyle tüm düzenlemeleri yapacağım (eklediğim metinler tamamen ASCII, dolayısıyla kodlama bozulmaz):

88 karakter satır sınırına takılmamak için 1. ve 3. düzenlemelerin metnini yeniden sarmalayayım:

Bölgenin ham baytlarına bakayım:

İlk satır sonu `\n`ymiş, deseni düzelteyim:

Tüm düzenlemeler uygulandı. Şimdi test dosyası için benzer bir betik yazmadan önce satır sonlarını kontrol edeyim:

Test dosyası saf CRLF. Test eklemek için ikinci betiği yazıyorum:

Şimdi doğrulama: satır sonu bütünlüğü ve testleri çalıştırma:

Satır sonları ve kodlama korunmuş (non-ascii bayt sayıları orijinalle aynı). pytest çıktısı görünmedi, ayrı çalıştırayım:

pytest kurulu değil; kurup testleri çalıştırayım:

Ağ erişimi yok, pytest kurulamıyor. Stdlib `doctest` ile doctest'leri ve doğrulama betiğiyle test durumlarını manuel çalıştıracağım. Önce humanize'ın babel'siz import edilip edilemeyeceğini kontrol edeyim:

`_version.py` build sırasında üretiliyor. pyproject'a bakıp geçici olarak üreteyim:

Bir hata buldum: `10**100, short=True` → `'1.0googol'` olmuş, boşluk eksik. googol kısaltması olmadığı için tam adı boşlukla yazılmalı. Düzelteyim:

Yorum satırını da içerecek şekilde betiği düzelteyim:

Şimdi pytest olmadan gerçek test dosyasını çalıştıracak bir shim yazıp, doctest'lerle birlikte doğrulayayım:

Doctest'ler geçti (61 örnek). Shim'e `ids` parametresini ekleyeyim:

Hızlı hata ayıklama yapayım:

Sorun runner'da: `test_intcomma_large_integer` skaler parametreler kullanıyor (`sign=1`). Runner'ı düzelteyim:

İkinci düzenleme satırları birleştirmiş. Düzeltelim:

Hata bende: test durumlarında `short=True`'yu unutmuşum — `test_args` sadece değer içeriyor, çağrı `intword(*test_args)` olunca short hiç verilmiyor. Testi `humanize.intword(*test_args, short=True)` şeklinde çağıracak ve durum listesini sadeleştirecek şekilde yeniden yazayım:

Tüm testler geçti: **282 passed, 0 failed** + 61 doctest. Şimdi son kontroller (sözdizimi, satır uzunlukları, kodlama/satır sonu bütünlüğü):

Mükemmel. Son halini görsel olarak doğrulayıp, geçici dosyaları temizleyeyim:

Kod temiz ve varsayılan yol hiç dokunulmamış. Şimdi geçici dosyaları temizleyip git durumunu kontrol edeyim:

Yalnızca hedeflenen iki dosya değişmiş. Son bir diff incelemesi yapayım:

Diff doğru görünüyor. Yalnızca tırnak stili tutarsız (ruff format çift tırnak kullanır). Tekdüze hale getireyim ve son doğrulamayı yapayım:

`_version.py`'yi silmiştim; kontrol için geçici yeniden oluşturup çalıştırayım:

Tamamlandı. `intword` fonksiyonuna `short` parametresi eklendi ve testleri yazıldı.

## Yapılan değişiklikler

**`src/humanize/number.py`**
- `intword(value, format="%.1f", short=False)` — yeni `short` parametresi, varsayılanı `False` (varsayılan davranış birebir aynı kaldı; uzun form kod yoluna hiç dokunulmadı).
- `human_powers` ile hizalı `_SHORT_SUFFIXES` tablosu eklendi: **K, M, B, T, Qa, Qi, Sx, Sp, Oc, No, Dc** (binlik→desilyon). Kısaltmalar evrensel olduğu için çevrilmez; **googol**'ün standart bir kısaltması olmadığından tam adı boşlukla korunur (`1.0 googol`).
- Docstring güncellendi; 4 yeni doctest örneği eklendi (`12.4K`, `1.0M`, `1.2B`, `8.1Dc`).

**`tests/test_number.py`**
- `test_intword_short`: 39 durum — tüm basamaklar, negatifler, yuvarlama taşmaları (`999999999` → `1.0B`), özel `format` değerleri (`%.0f`, `%0.2f`…), `None`/`NaN`/`±Inf`, googol ve desilyon–googol boşluğu (`10**36` → `1000.0Dc`).
- `test_intword_short_rounding_rollover`: uzun formdaki gibi `10**n − 1` değerlerinin sonraki eke taşınmasını doğrular.
- `test_intword_short_default_off`: `short` verilmediğinde ya da `short=False` olduğunda çıktının değişmediğini garanti eder.
- `test_intword_powers` genişletildi: `_SHORT_SUFFIXES` ile `human_powers`'ın hizası denetlenir.

Örnekler: `intword(1_200_000, short=True)` → `'1.2M'`, `intword(3_400_000_000, short=True)` → `'3.4B'`, `intword("12400", "%.3f", short=True)` → `'12.400K'`.

## Doğrulama

Ortamda pytest kurulamadı (ağ erişimi yok), bu yüzden gerçek `tests/test_number.py` dosyasını stdlib ile çalıştıran bir mini-runner kullandım:
- **Doctest: 61 örnek, 0 hata** · **Testler: 282 geçti, 0 başarısız**
- Dosya bütünlüğü: her iki dosya da tamamen CRLF kaldı; non-ASCII bayt sayıları (72 ve 84) orijinalle aynı — kodlama bozulmadı. Tüm satırlar ≤ 88 karakter.
- Geçici betikler ve build sırasında üretilen `_version.py` temizlendi; git durumunda yalnızca bu iki dosya değişmiş halde.