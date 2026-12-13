İkisinin imzasını ve davranışını koddan doğrulayarak yanıtlayayım.

İkisini canlı olarak karşılaştırmak için hızlı bir demo çalıştırayım:

`_version.py` hatch-vcs'in ürettiği dosya olduğu için yok; repo'ya dokunmadan demo script'inde sahte modül enjekte edip çalıştırayım:

Demo, beklenen davranışı doğruladı. İşte karşılaştırma:

# `naturaldelta` vs `precisedelta`

İkisi de `timedelta` (veya saniye cinsinden sayı) alır, ancak **felsefeleri tamamen zıt**:

| | `naturaldelta` | `precisedelta` |
|---|---|---|
| **Amaç** | Bulanık, tek birimli, "insan gibi" ifade | Kesin, bileşik, tam döküm |
| **Çıktı şekli** | Tek birime **yuvarlanır**: `an hour`, `2 days` | **Tüm bileşenler** listelenir: `2 days, 1 hour and 33.12 seconds` |
| **Kesirli değer** | Yok | Var (`%0.2f` varsayılan, `format=` ile değişir) |
| **Çok küçük süre** | `a moment` | `0 seconds` (veya `minimum_unit` ile milisaniye) |
| **`minimum_unit`** | Yalnızca `seconds`/`milliseconds`/`microseconds` (başka verilirse `ValueError`) | **Herhangi bir birim** (`minutes`, `years` dahil) |
| **Ekstra kontrol** | `months=True/False` (ay-yıl arası bulanıklık, 30.5 gün/ay) | `suppress=[...]` (birim gizleme), `format=` |
| **Dönüştürülemeyen giriş** | Değiştirilmeden döner (`str(value)`) | Değiştirilmeden döner (`str(value)`) |

## Canlı karşılaştırma (az önce çalıştırdım)

| `timedelta` | `naturaldelta` | `precisedelta` |
|---|---|---|
| `1:02:00` | `an hour` | `1 hour and 2 minutes` |
| `2 days, 1:00:33.123` | `2 days` | `2 days, 1 hour and 33.12 seconds` |
| `400 days` | `1 year, 1 month` | `1 year, 1 month and 4 days` |
| `4 ms` | `a moment` | `0 seconds` |

Dikkat: `1:02:00` için `naturaldelta` **dakikayı çöpe atar** ("an hour"); `precisedelta` onu korur.

## Hangi durumda hangisi?

**`naturaldelta` kullanın — UI / kullanıcıya hitap eden metinler:**
- "3 minutes ago", "son güncelleme: 2 hours ago" gibi sohbet/zaman damgası göstergeleri (zaten `naturaltime` bunu sarar)
- Kullanıcının saniye hassasiyetinde bilgiye ihtiyacı yoksa; kısa ve okunabilirlik öncelikse
- Örn. `naturaldelta(4ms)` → `a moment` gayet yeterli

**`precisedelta` kullanın — teknik/raporlama bağlamları:**
- Test koşusu süresi, iş tahmini ("2 days, 1 hour and 33.12 seconds"), SLA/log çıktıları
- Sürenin **bileşimi** önemliyse (sadece "1 year" değil, "1 year, 1 month and 4 days")
- Birimleri kendiniz yönetmek istiyorsanız:
  - `suppress=['days']` → `49 hours and 33 seconds` (gizlenen birimin değeri üst birime taşınır)
  - `minimum_unit="minutes"` → `0.02 minutes` (naturaldelta bunu yapamaz!)
  - `format='%0.0f'` gibi özel kesir biçimi

**Pratik kural:** Kullanıcıya "ne kadar önce" diyecekseniz `naturaldelta` (veya `naturaltime`); "tam olarak ne kadar" sorusunu yanıtlıyorsanız `precisedelta`.

Not: İkisi de `i18n.activate()` ile yerelleşir — örn. `precisedelta` Türkçe ayarlı ortamda `"1 saat ve 2 dakika"` benzeri çıktı üretir. Bu analizi doğrulamak için kullandığım geçici `sys.modules` hilesi dışında repoya hiçbir dosya eklenmedi/değiştirilmedi.