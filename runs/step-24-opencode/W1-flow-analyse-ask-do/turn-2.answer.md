## `naturaldelta` vs `precisedelta`

### `naturaldelta` — "yaklaşık/tahmini" (fuzzy)
Tek bir birime **yuvarlar**, anlamlı olan tek bir birim döndürür (src/humanize/time.py:94):
- `timedelta(seconds=1001)` → `'17 minutes'`
- `timedelta(seconds=1)` → `'a second'`, çok küçük → `'a moment'`
- `timedelta(days=365)` → `'a year'`, `'1 year, 2 months'` gibi en fazla iki parça

Duyarlılık yok: 1000 sn ile 1014 sn aynı sonucu verir. `minimum_unit` için yalnızca `seconds`/`milliseconds`/`microseconds` desteklenir (time.py:140). `naturaltime` de bu fonksiyon üzerine kuruludur (time.py:303).

### `precisedelta` — "kesin/ayrıntılı"
Delta'yı **hiçbir hassasiyet kaybetmeden** birden çok birime böler (src/humanize/time.py:476):
- `timedelta(seconds=3633, days=2, microseconds=123000)` → `'2 days, 1 hour and 33.12 seconds'`
- `minimum_unit` **herhangi bir birim** olabilir (mikrosaniyeden yıla); gerekirse birimi otomatik büyütür
- `suppress=["days"]` → `'"49 hours and 33.12 seconds'` (baskılanan birimin değeri alt birimlere aktarılır)
- `format="%0.4f"` ile kesirli kısım kontrol edilir

### Hangisi ne zaman?
| Durum | Kullanılacak |
|---|---|
| Arayüzde "3 dakika önce" gibi kaba zaman etiketleri | `naturaldelta` / `naturaltime` |
| Yaklaşık yeterli, kısa özet isteniyorsa | `naturaldelta` |
| Süre raporları, log, test süresi, tam döküm gerekiyorsa | `precisedelta` |
| Mikrosaniye/yıl gibi uç birimler ya da birim gizleme gerekliyse | `precisedelta` |

Kısacası: kullanıcıya "insan gibi" göstermek için `naturaldelta`, süreyi **doğru ve eksiksiz** ifade etmek için `precisedelta`.