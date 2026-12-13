Önce `naturaldelta`'nın gövdesini ve mevcut test stilini tam olarak inceleyeyim.

Kod ve test stilini netleştirdim. Planım şu:

**Plan**
1. `naturaldelta` imzasına `short: bool = False` ekleyeceğim (pozisyonel uyumluluk korunur; `naturaltime` etkilenmez).
2. Mevcut if/elif zincirini koruyup her dalın başına tek satırlık short dönüşü ekleyeceğim — `3h`, `2m`, `1mo`, `1y, 1mo`, `4ms`, `4us`; `a moment` → `now`. Kısaltmalar locale'den bağımsız sabit olacak (`s/m/h/d/w yok/zaten hafta dalı yok`), böylece varsayılan davranış ve çeviriler birebir aynı kalır.
3. Docstring'e `short` açıklaması + doctest örnekleri (`--doctest-modules` ile CI'da test edilir).
4. `tests/test_time.py`'ye mevcut stile uygun (parametrize CSV, Arrange/Act/Assert) 4 test ekleyeceğim.
5. Doğrulama: pytest yoksa kendi koştuğum senaryo script'i + doctest örnekleriyle test edeceğim.

`pytest`/`freezegun` bu ortamda yok ve PyPI erişimi kapalı — testleri CI uyumlu ekleyip doğrulamayı birebir aynı case'leri koşan bir runner ile yapacağım. Şimdi değişiklikleri uyguluyorum:

Şimdi değişiklikleri doğrulayayım. `pytest` olmadığı için, **gerçek test dosyasını AST ile parse edip** parametrize case'lerini oradan çeken ve hepsini koşan bir runner kullanacağım — böylece eklediğim test değerlerinin kendisi de doğrulanmış olacak:

Runner'da `dt` adını çözmem gerekiyor (test dosyası `dt.timedelta(...)` kullanıyor). Küçük düzeltme:

`__builtins__`'ı tamamen açıp (kendi dosyamız, güvenli) tekrar koşturayım:

Runner'a `with freeze_time():` bloğu içindeki sabitleri de çözmesini ekleyeyim (naturaldelta case'leri için değerler önemsiz, sadece eval hatasız olmalı):

PowerShell'de yeni satır kaçışı `` `n `` olmalı; düzeltip tekrar:

Dosyada önceki bozuk satır duruyor — doğrudan o satırı onarayım:

`NOW` sabiti hâlâ çözülmemiş — hızlı teşhis:

`NOW` bulunuyor ama eval'i sessizce başarısız oluyor (exception yutuluyor). Diagnostik koşturayım:

Teşhis gösteriyor ki mantık çalışıyor — runner dosyası önceki global replace'lerle bozulmuş. Temiz tek seferde yeniden yazıp koşturayım:

`FakeDate` sınıfı çözülemiyor — ama bizim koştuğumuz testler zaten onu kullanmıyor. Toplama aşamasında çözülemeyen parametrize'ları atlayalım:

Tüm 69 case geçti — tek başarısızlık benim runner'daki yanlış sanity iddiam (`naturaldelta(3h)` → `'3 hours'`, `'an hour'` değil). Düzeltip son kontrolü yapayım:

Tüm doğrulamalar geçti. Son bir kontrol olarak diff'i gözden geçireyim:

Tamamlandı. Özet:

## Yapılan değişiklikler

**`src/humanize/time.py`** — `naturaldelta`'ya `short: bool = False` parametresi eklendi:
- **İmza**: parametre en sona eklendi → `naturaldelta(delta, months, minimum_unit)` çağıran `naturaltime` ve mevcut kullanıcılar etkilenmez.
- **Mevcut if/elif zinciri korundu**; her dalın başına tek satırlık `if short:` dönüşü eklendi. Kısaltmalar **locale'den bağımsız sabit**: `us`, `ms`, `s`, `m`, `h`, `d`, `mo`, `y`; bileşik `1y, 1mo`; `a moment` → `now`. Örn: `naturaldelta(timedelta(hours=3), short=True)` → `'3h'`, `days=400` → `'1y, 1mo'`.
- **Docstring**: `Args`'a `short` açıklaması + `Examples`'a iki doctest örneği eklendi (CI'daki `--doctest-modules` bunları da test eder).

**`tests/test_time.py`** — mevcut stile uygun (parametrize CSV, Arrange/Act/Assert) 4 test, **30 case**:
1. `test_naturaldelta_short` (18 case) — temel kısa formlar, hem `timedelta` hem saniye girdisiyle
2. `test_naturaldelta_short_minimum_unit` (6 case) — `ms`/`us`/`s` ile
3. `test_naturaldelta_short_without_months` (2 case) — `months=False` + short
4. `test_naturaldelta_short_false_is_default` (4 case) — `short` verilmezse/`False` ise çıktının eski uzun form olduğunun doğrulaması

## Doğrulama

Bu ortamda `pytest`/`freezegun` yok ve PyPI erişimi kapalı; o yüzden **gerçek `tests/test_time.py` dosyasını AST ile parse edip** parametrize case'lerini dosyadan çeken bir runner yazıp koştum:
- ✅ Yeni short testleri: 30/30 geçti
- ✅ **Regression**: mevcut `naturaldelta` testleri (39 case) — 39/39 geçti → **varsayılan davranış birebir aynı**
- ✅ Doctest örnekleri + `naturaltime`'ın etkilenmediği doğrulandı (`'3 hours ago'`)

Notlar: Bu bir `git status` temiz başlangıç üstünde sadece bu 2 dosyada 141 satır ekleme ile sonuçlandı (`git diff --stat` doğrulandı). Kısaltmalar bilinçli olarak çevrilmiyor (evrensel kompakt biçim); isterseniz sonraki adımda `naturaltime`'a da `short` geçirebilir veya README'ye örnek ekleyebilirim.