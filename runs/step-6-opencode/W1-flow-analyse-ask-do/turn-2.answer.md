İkisi de `timedelta` (veya saniye sayısı) alır ama amaçları farklı:

## `naturaldelta` — yaklaşık / "insani" (src/humanize/time.py:94)
Tek bir anlamlı birime **yuvarlar**, bulanık sonuç verir:
- 1001 saniye → `'17 minutes'`
- 45 gün → `'a month'` (ay ≈ 30.5 gün kabulüyle)
- Çok küçük değer → `'a moment'`

Tek birim döner, gerisi atılır. `naturaltime` ("3 minutes ago" kipi) bunun üzerine tense ekler.

## `precisedelta` — kesin / tam (src/humanize/time.py:476)
Zamanı **hiç kaybetmeden** tüm birimlerle yazar ve üç parametreyle kontrol verir:
- `minimum_unit`: en küçük birim (`"microseconds"` vb.)
- `suppress`: istenmeyen birimleri atar, değeri üst birimlere taşar (`suppress=['days']` → `'49 hours and 33.12 seconds'`)
- `format`: kesirli kısmın biçimi (`"%0.4f"`)

## Hangisi ne zaman?
- **`naturaldelta`**: kullanıcıya "5 dakika önce" gibi kabaca süre göstermek — sohbet mesajları, bildirimler, feed zaman damgaları. İnsan "yaklaşık" bekler.
- **`precisedelta`**: süreyi doğru raporlamak — iş/job çalışma süresi, log kaydı, test süresi, faturalandırma gibi toplamın birebir korunması gereken durumlar.

Kısacası: **sohbet için naturaldelta, rapor için precisedelta.**