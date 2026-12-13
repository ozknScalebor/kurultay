İki fonksiyonun kaynak kodunu okuyup net bir karşılaştırma yapayım:

Farkı somutlaştırmak için aynı değerlerle hızlı bir karşılaştırma çalıştırayım:

Komut tek satırda çalışmadı — küçük bir betik dosyasıyla deneyeyim (geçici dosya, projeyi değiştirmiyor):

Paket kurulu değil; `src` dizinini `PYTHONPATH`'e ekleyerek çalıştırayım:

`_version.py`, build sırasında hatch-vcs tarafından üretilen otomatik bir dosya (gitignored artifact) — demo için geçici bir stub oluşturup, sonrasında temizleyeceğim:

Demo başarılı. Şimdi geçici dosyaları temizleyip projeyi olduğu gibi bırakıyorum:

# `naturaldelta` vs `precisedelta`

## Temel Fark

| | `naturaldelta` | `precisedelta` |
|---|---|---|
| **Felsefe** | 🫥 **Bulanık (fuzzy)** — insanın "kafasında tuttuğu" hassasiyet | 🎯 **Kesin (precise)** — süreyi kayıpsız temsil etmeye çalışır |
| **Format** | Tek birim: `'2 minutes'` | Birden fazla birim: `'1 minute and 30 seconds'` |
| **Yaklaşma** | En yakın tek birime **yuvarlar** (`90s → '2 minutes'`) | Birimler arası **bölerek** korur (`1m 30s`) |
| **`minimum_unit`** | Sadece `seconds` / `milliseconds` / `microseconds` | Tüm birimler (dakika, saat, gün...) |
| **Ekstra özellikler** | `months` (yıl-altı bulanıklık) | `suppress` (birim gizle), `format` (`%0.2f`) |
| **Çok küçük süreler** | `'a moment'` | `'0.40 seconds'` gibi sayısal değer |

## Gerçek Çıktı Karşılaştırması

```
Input                    | naturaldelta()         | precisedelta()
-------------------------|------------------------|---------------------------------
0:01:30                  | 2 minutes              | 1 minute and 30 seconds   ← dikkat!
2:30:00                  | 2 hours                | 2 hours and 30 minutes
45 days                  | a month                | 1 month and 14 days
400 days                 | 1 year, 1 month        | 1 year, 1 month and 4 days
4 milliseconds           | a moment               | 0.40 seconds
2g 1s 33.123sn           | 2 days                 | 2 days, 1 hour and 33.12 seconds
```

## `precisedelta`'ya Özel Özellikler

```python
delta = timedelta(seconds=3633, days=2, microseconds=123000)

precisedelta(delta, suppress=["days"])        # '49 hours and 33.12 seconds'
#   → günleri gizle, değeri alt birimlere yığıp aynı süreyi koru

precisedelta(delta, minimum_unit="microseconds")
#   → '2 days, 1 hour, 33 seconds and 123 milliseconds'

precisedelta(delta, format="%0.4f")           # '... 33.1230 seconds'
```

`naturaldelta`'nın tek esnekliği: çok küçük sürelerde `minimum_unit="milliseconds"` vermek (`'a moment'` yerine `'4 milliseconds'`).

## Hangi Durumda Hangisi?

### `naturaldelta` kullanın:
- ✅ **Kullanıcı arayüzü** — mesaj listeleri, bildirimler, `'3 minutes ago'` etiketleri
- ✅ Sohbet/makale görselinde "ne kadar önce" bilgisi
- ✅ İnsan okuyacak; kimse `'1 hour, 23 minutes and 47 seconds ago'` okumak istemez
- Not: `naturaltime()` zaten bunun üzerine tense (ago/in) ekler; UI'da genelde o kullanılır

### `precisedelta` kullanın:
- ✅ **Raporlar, loglar, teknik çıktılar** — sürenin gerçek bileşimi önemliyse
- ✅ **Süre hesapları** — "1 hafta kaç saniye?" gibi toplamların kaybolmaması gereken yerler
- ✅ İki zaman damgası arasındaki **gerçek farkı** göstermeniz gerekiyorsa
- ✅ Belirli bir birimi gizleyip (`suppress`) alternatif ölçekte göstermek isterseniz

## 🎯 Kısa Kural

> **İnsana okutacaksan → `naturaldelta` (veya `naturaltime`).**
> **Makine/süreç doğruluğu önemliyse veya süre büyüklüğü kritikse → `precisedelta`.**

Pratikte: `naturaldelta` "yaklaşık ne kadar" sorusuna, `precisedelta` "tam olarak ne kadar" sorusuna cevap verir. Kodda ikisi de aynı `Unit` enum'u ve `_quotient_and_remainder` altyapısını paylaşır; `naturaldelta` tek birime yuvarlarken `precisedelta` hiyerarşik bölme yapar.

*Not: Demo için geçici oluşturduğum `_demo_delta.py` ve üretilen `_version.py` stub'ını temizledim; proje ilk halinde.*