İyi bir küçük özellik. Önce `time.py`'nin başını, `Unit` enum'unu, `naturaltime`'ın `naturaldelta`yı nasıl çağırdığını ve mevcut test stilini görmek için okuyayım; sonra küçük bir planla uygulayacağım.

`naturaltime`, `naturaldelta`yı 3 konumsal argümanla çağırıyor — yeni parametreyi `minimum_unit`'ten sonra eklemek geriye uyumluluğu korur. Test stilini görmek için ilgili bölümleri okuyayım:

Stil net. Şimdi ortamda test araçları var mı kontrol edeyim (`pytest`, `freezegun`, doctest için `dateutil`) ve `docs/time.md`'nin dokümantasyon yaklaşımına bakayım:

Ortamda `pytest`, `freezegun`, `dateutil` yok — bilgisayara bir şey kuramayacağım için pytest paketini çalıştıramam; yazacağım testleri eşdeğer bir manuel senaryo ile (aynı beklenen değerleri gerçek fonksiyona karşı) doğrulayacağım ve bunu raporda net belirteceğim. `docs/time.md` mkdocstrings ile docstring'i otomatik render ediyor, yani dokümantasyon docstring'de yaşayacak.

## Plan

1. **`src/humanize/time.py`**: `naturaldelta`'ya `short: bool = False` parametresi (imzada en sona — `naturaltime`'ın 3 konumsal çağrısı bozulmaz). Kısa biçim mantığı için `_naturaldelta_short` yardımcı fonksiyonu: uzun biçimdeki bulanıklaştırma mantığını birebir aynalar (`an hour` → `1h`, `1 year, 4 months` → `1y, 4mo`, `a moment` → `0s`), birim kısaltmaları yerelleştirilmez. Varsayılan kod yoluna dokunulmaz.
2. **`tests/test_time.py`**: mevcut stile uygun `short=True` testleri + `months=False` ve alt-saniye birimleri kombinasyonları.
3. Manuel doğrulama: uzun biçimin değişmediğini mevcut test verileriyle, kısa biçimi yeni beklenen değerlerle kontrol.

Uyguluyorum:

Kod tamam. Şimdi testleri ekliyorum:

Şimdi doğrulama: pytest kurulu olmadığı için, test dosyasındaki parametrize listelerini AST ile birebir çekip gerçek fonksiyona karşı koşan bir doğrulama senaryosu çalıştıracağım — hem yeni kısa testleri hem de mevcut uzun biçim beklentilerini (varsayılanın değişmediğinin kanıtı için):

Kütüphane değil, **doğrulama senaryom** hatalı: `case_fn` assert'lerle çalışıp `None` döndürüyordu, ben sonra `None == "a moment"` karşılaştırması yaptım. Dikkat edin: hiçbir satırda `AssertionError` ("HATA") yok — yani fonksiyon çıktıları aslında beklenenlerle eşleşiyor. Senaryoyu düzeltip yeniden koşuyorum:

Her şey geçti. Son bir kontrol olarak değişikliklerin diff'ini gözden geçireyim:

Tamamlandı. İki dosya değişti (+197 satır, yalnızca ekleme — mevcut kod satırı değiştirilmedi):

## Yapılan değişiklikler

**`src/humanize/time.py`** (+113)
- `naturaldelta` imzası: `naturaldelta(value, months=True, minimum_unit="seconds", short=False)` — parametre en sona eklendi, bu yüzden `naturaltime`'ın `naturaldelta(delta, months, minimum_unit)` konumsal çağrısı ve mevcut tüm kullanıcılar etkilenmez.
- Yeni `_naturaldelta_short()` yardımcı fonksiyonu: uzun biçimdeki bulanıklaştırma mantığını (round, 30.5 günlük ay, "ties-to-even" gibi) **birebir aynalar**, sadece biçim farklıdır. Gövdede tek dokunuş: `if short: return _naturaldelta_short(...)` — `short=False` yolunda orijinal kodun hiçbir satırı çalışmıyor.
- Docstring'e `short` açıklaması ve doctest örnekleri eklendi (`docs/time.md` bunları mkdocstrings ile otomatik alır).

**Kısa biçim karşılıkları** (yerelleştirilmeyen, sabit):

| Uzun | Short | | Uzun | Short |
|---|---|---|---|---|
| `a moment` | `0s` | | `a month` / `N months` | `1mo` / `Nmo` |
| `a second` / `N seconds` | `1s` / `Ns` | | `a year` / `N years` | `1y` / `Ny` |
| `a minute` / `N minutes` | `1m` / `Nm` | | `1 year, 4 months` | `1y, 4mo` |
| `an hour` / `N hours` | `1h` / `Nh` | | `N milliseconds` / `N microseconds` | `Nms` / `Nµs` |

**`tests/test_time.py`** (+84, mevcut stile uygun `parametrize`)
- `test_naturaldelta_short` — 39 durum (yuvarlama kenarları, negatif girdi simetrisi, `NaN`, 999.999.999 gün, `1,141y` dahil)
- `test_naturaldelta_short_nomonths` — `months=False` kombinasyonu
- `test_naturaldelta_short_subsecond` — `minimum_unit` × short kombinasyonları (`0s`, `4ms`, `5µs`, `101ms`)

## Doğrulama durumu

⚠️ Bu makinede **pytest/freezegun kurulu değil** ve kurulum yapmamam gerekiyor — yani pytest süitesini gerçekten koşamadım. Bunun yerine test dosyasındaki parametrize listelerini AST ile birebir çekip gerçek fonksiyona karşı koşan bir senaryo ile doğruladım:

```
test_naturaldelta (mevcut, uzun)       39/39  ✓ varsayılan değişmedi
test_naturaldelta_nomonths (mevcut)     4/4  ✓
test_naturaldelta_short (yeni)         39/39  ✓
test_naturaldelta_short_nomonths (yeni) 4/4  ✓
test_naturaldelta_short_subsecond (yeni) 5/5  ✓
```

Ek olarak `naturaltime` çıktısı, non-finite değerler (`nan`/`inf` short'ta da değişmeden dönüyor), geçersiz `minimum_unit` → `ValueError` ve taşan sonlu değer → `OverflowError` kontrol edildi; `py_compile` temiz. **pytest süitesi bu makinede koşulamadı** — CI'da koşacaktır; dokümandaki doctest örneği (`dateutil` bağımlı olan hariç, benimki bağımsız) elle doğrulandı.

Tasarım kararları (beğenmezseniz değiştirebilirim): kısa biçim yerelleştirilmez ("3h" her dilde aynı); `a moment` → `0s`; dakika `m` ile ay `mo` ayrımı; büyük yıl sayılarında binlik ayraç korunur (`2,739,726y`).