İkisinin kaynak koduna bakıp farkı net şekilde özetleyeyim.

`naturaldelta`'yı gördüm; şimdi `precisedelta`'nın imzası ve gövdesine bakıyorum.

Kaynak koddan (`src/humanize/time.py`) netleşti; fark özetle şu:

## Temel fark

**`naturaldelta`** (time.py:94) — **yaklaşık, tek birimli** gösterim. Süreyi "anlamlı gelen en yakın birime" yuvarlar, geri kalanı atar:

```pycon
>>> naturaldelta(dt.timedelta(seconds=3633, days=2))
'2 days'
>>> naturaldelta(dt.timedelta(seconds=1001))
'17 minutes'
>>> naturaldelta(dt.timedelta(milliseconds=4))
'a moment'
```

**`precisedelta`** (time.py:476) — **tam, çok birimli** çözümleme. Süreyi birimlerine ayırıp virgülle (yerelleştirilmiş "and" ile) birleştirir:

```pycon
>>> precisedelta(dt.timedelta(seconds=3633, days=2, microseconds=123000))
'2 days, 1 hour and 33.12 seconds'
```

## Parametre farkları

| | `naturaldelta` | `precisedelta` |
|---|---|---|
| `minimum_unit` | Yalnızca `seconds`/`milliseconds`/`microseconds` kabul eder, aksi `ValueError` | `Unit` enum'undaki her birim (dakika, saat, gün…) geçerli |
| Diğer ayarlar | `months=True` (1 ay = 30.5 gün varsayımı) | `suppress` (gizlenecek birimler), `format` (kesirli kısım biçimi) |
| Netlik | Süreyi **yuvarlar** (bilgi kaybı var) | Doğru gösterir; birimleri taşırma mantığıyla dengeler (59.9 dk → "1 hour") |

`precisedelta`'nın iki özel kabiliyeti:

```pycon
# Birim gizleme — kalan birimler telafi edilir:
>>> precisedelta(delta, suppress=["days"])
'49 hours and 33.12 seconds'

# Kesir biçimi ve alt birim çözünürlüğü:
>>> precisedelta(delta, minimum_unit="microseconds")
'2 days, 1 hour, 33 seconds and 123 milliseconds'
>>> precisedelta(delta, format="%0.4f")
'2 days, 1 hour and 33.1230 seconds'
```

## Hangisi ne zaman?

- **`naturaldelta`:** Hızlı, "kabaca ne kadar" cevabı yeterli olduğunda — arayüzdeki zaman damgaları, log satırları, "3 dakika önce" tarzı çıktılar. Zaten `naturaltime`'ın motoru da bu ("ago"/"from now" ekleyen o).
- **`precisedelta`:** Sürenin **tam bileşimi** önemli olduğunda — iş süreçleri, ETA/rapor çıktıları, faturalama, benchmark sonuçları. Ayrıca birimi ve görünümü kontrol etmeniz gerektiğinde (`suppress` ile "saat cinsinden söyle", `minimum_unit` ile "milisaniyeye kadar göster").

Pratik kural: kullanıcıya "yaklaşık ne kadar önce" diyorsanız `naturaldelta`; "ne kadar sürdü" sorusuna kesin cevap veriyorsanız `precisedelta`.