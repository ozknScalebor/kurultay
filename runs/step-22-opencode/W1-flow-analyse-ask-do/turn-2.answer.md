## Fark

**`naturaldelta`** (src\humanize\time.py:94) — *Kaba/yaklaşık* gösterim. Değeri en anlamlı tek birime yuvarlar, tek bir çıktı verir:
- `naturaldelta(dt.timedelta(seconds=3633))` → `"an hour"` (3633 sn = 1 saat 33 dk, ama dk'lar atılır)
- Çok küçük değerler → `"a moment"`, zamanın "ne kadar önce/sonra" olduğu için değil, "ne kadar sürdü" anlamında kullanılır (`naturaltime`'ın tensiz hali).

**`precisedelta`** (src\humanize\time.py:476) — *Hassas* gösterim. Değeri birden fazla birime böler, hiçbir zaman kaybetmez:
- `precisedelta(delta)` → `"2 days, 1 hour and 33.12 seconds"`

**Ekstra yetenekleri:**
- `minimum_unit` — en küçük birimi seçersiniz (`"milliseconds"`, `"microseconds"` vb.); fonksiyon hassasiyet kaybetmemek için birimi otomatik yeniden ayarlar
- `suppress` — istediğiniz birimleri gizler, kalan birimler değeri korur: `suppress=["days"]` → `"49 hours and 33.12 seconds"`
- `format` — kesirli kısım formatı: `format="%0.4f"` → `"33.1230 seconds"`

## Hangi durumda hangisi?

| Durum | Kullan |
|---|---|
| "3 dakika önce", "2 gün önce" gibi arayüz etiketleri, kabaca geçen süre | `naturaldelta` |
| Süre ölçümü, işlem istatistiği, log'da net süre (`1 saat 33 dk 12.5 sn`) | `precisedelta` |
| Milisaniye/mikrosaniye hassasiyeti gerekiyorsa | `precisedelta` (`naturaldelta` saniyeden aşağısını desteklese de yuvarlar) |
| Belirli bir birimi gizleme (gün yerine toplam saat) | `precisedelta` + `suppress` |

Kısacası: **insana hızlıca bilgi vermek için `naturaldelta`, zamanı doğru ve eksiksiz göstermek için `precisedelta`.**