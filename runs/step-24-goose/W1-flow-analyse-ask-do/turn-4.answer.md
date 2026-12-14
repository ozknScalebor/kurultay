Önce `naturaldelta`'nın kalan kısmını ve mevcut test stilini okuyayım:

Yapı net. Şimdi `naturaldelta`'ya `short` parametresini ekliyorum — önce imza ve docstring, sonra tüm dallar:

Belki satır sonları farkı var — daha küçük parçalarla düzenleyeyim:

Düzenleme aracı çok satırlı eşleşmede zorlanıyor — dosyanın satır sonlarını kontrol edeyim:

Dosya CRLF satır sonlarıyla yazılmış (701 satırın tamamı) — edit aracı buna takılıyor. Encoding/kod kuralını bozmayacak şekilde, satır sonlarını koruyan bir Python betiğiyle yamalayacağım (repoda ASCII-only dosya, encoding riski yok). Önce test dosyasının başına bakayım:

Her iki dosya da tam CRLF. Şimdi yama betiğini yazıp çalıştırayım (repo dışına kaydediyorum, satır sonları bayt düzeyinde korunuyor):

Yamalar uygulandı. Doğrulama ve test zamanı:

Satır sonları korundu (735 CRLF, sıfır karışık LF). pytest kurulu değil — kurup testleri çalıştırayım. (Test dosyasındaki 8 non-ascii baytın önceden var olup olmadığını da doğrulayayım):

8 bayt önceden var olan `µ` yorum karakterleriymiş (benim eklediklerim hariç) ✓. Ama pip ağa erişemiyor. Alternatif arayayım:

Ağ yok, pytest kurulamıyor. O zaman gerçek test dosyasını stub pytest/freezegun ile yükleyip `naturaldelta` testlerini birebir çalıştacak bir doğrulayıcı yazayım — hem yeni hem mevcut (regresyon) testler koşacak:

Tek hata benim test beklentimden kaynaklı: `timedelta(microseconds=4000)` (yani 4ms) **varsayılan** `minimum_unit` ile uzun modda da `"a moment"` döner (4ms saniyenin altı); `"4ms"` ancak `minimum_unit="milliseconds"` ile gelir (o test zaten geçiyor). Test beklentisini doğrusuna çeviriyorum:

Tüm 76 durum geçti 🎉 Birkaç ek testi de koşup `naturaltime`'ın etkilenmediğini doğrulayayım ve son kodu gözden geçireyim:

Son bir gözden geçirme yapıp geçici betikleri temizleyeyim:

# Tamamlandı ✅ `naturaldelta`'ya `short` parametresi eklendi

## Yapılan değişiklikler (2 dosya)

**`src/humanize/time.py`** — `naturaldelta` yeni imza:
```python
def naturaldelta(value, months=True, minimum_unit="seconds", short=False) -> str
```
Docstring'e `short` açıklaması ve örnek eklendi (`'30m'`). Tüm dönüş dalları (24 nokta) short modu destekliyor.

**`tests/test_time.py`** — 4 yeni test: `test_naturaldelta_short` (27 durumlu parametrize), `test_naturaldelta_short_minimum_unit`, `test_naturaldelta_short_nomonths`, `test_naturaldelta_short_default_unchanged`.

## Çıktı tablosu

| Girdi | Uzun (varsayılan) | `short=True` |
|---|---|---|
| 3 saat | `3 hours` | `3h` |
| 45 dk | `45 minutes` | `45m` |
| 30 sn / 1 sn | `30 seconds` / `a second` | `30s` / `1s` |
| 400 gün | `1 year, 1 month` | `1y 1mo` |
| 369 gün | `1 year, 4 days` | `1y 4d` |
| 999_999_999 gün | `2,739,726 years` | `2739726y` |
| 4 ms (`minimum_unit="milliseconds"`) | `4 milliseconds` | `4ms` |
| 500 µs (`minimum_unit="microseconds"`) | `500 microseconds` | `500us` |
| < 1 sn (varsayılan birim) | `a moment` | `a moment` (değişmedi) |

## Tasarım kararları

- **Yuvarlama birebir aynı**: `90s → '2m'`, `1.5h → '2h'`, `23h50m50s → '1d'` — uzun moddaki `round()` davranışı (banker's rounding) korundu.
- **Bileşik değerler boşlukla**: `1y 4d`, `1y 1mo`; kısa modda binlik ayracı yok (`2739726y`).
- **Kısa biçimler yerel(bağımsız)**: `h`, `m`, `d` sabit — aksi halde 37 `.po` dosyasına yeni msgid eklemek gerekirdi. `"a moment"` ise olduğu gibi (çevrilmiş) kaldı. Bu sınır docstring'de belgeli.
- **Geriye dönük uyum**: `short` sondadır; `naturaldelta(x, False)` gibi pozisyonel çağrılar bozulmaz. `naturaltime` parametreyi aktarmıyor → çıktısı değişmedi.

## Doğrulama

Bu ortamda ağ olmadığı için pytest kurulamadı; bunun yerine **gerçek `tests/test_time.py` dosyasını** stub pytest/freezegun ile yükleyip koştum:

```
test_naturaldelta            39 durum ✓  (mevcut regresyon)
test_naturaldelta_nomonths    4 durum ✓
test_naturaldelta_non_finite  3 durum ✓
test_naturaldelta_short      27 durum ✓
+ minimum_unit / nomonths / default_unchanged ✓
TOPLAM: 76 durum, 0 başarısız
```

Ek olarak imza/varsayılan değer, pozisyonel çağrılar ve `naturaltime` çıktıları ayrıca doğrulandı.

## Dosya bütünlüğü notu

İki dosya da CRLF satır sonlarıyla yazılmış; düzenlemeyi edit aracı CRLF'te eşleştirmediği için satır sonlarını **bayt düzeyinde koruyan** bir yama kullandım: `time.py` 735 CRLF / 0 karışık LF, dosya tamamen ASCII kaldı; test dosyasındaki 8 non-ASCII bayt önceden var olan `µ` yorumları (dokunulmadı). Kodlama kuralı ihlali yok.

Ağ olan bir ortamda tam paket testini şöyle koşabilirsiniz: `pip install -e ".[tests]" && pytest tests/test_time.py`