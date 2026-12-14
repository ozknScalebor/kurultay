İki fonksiyonun gerçek dokümantasyonuna bakayım:

Kod okuması bitti. Davranışı doğrulamak için hızlı bir demo çalıştırayım:

`_version.py` hatch-vcs tarafından üretilen bir dosya (repoda yok) — projeye dokunmadan, geçici bir betikle demo çalıştırayım (temp klasörüne yazar, projeye dokunmaz):

Dosya aslında bir üst klasöre yazılmış (repo dışı — bu iyi). Oradan çalıştırayım:

# `naturaldelta` vs `precisedelta`

İkisi de aynı girdiyi alır (`timedelta` veya saniye sayısı) ama **felsefeleri tamamen zıt**. Canlı demo ile doğruladığım farklar:

## Temel fark

| | `naturaldelta` | `precisedelta` |
|---|---|---|
| **Amaç** | Kabaca, "insan gibi" tek birime yuvarlama | Kesin, çoklu birimli döküm |
| **Çıktı** | Tek birim: `'an hour'`, `'2 days'` | Tüm birimler: `'1 hour, 23 minutes and 45 seconds'` |
| **Kayıp** | Bilgi **bilerek** kaybedilir (yuvarlama) | Bilgi korunur (kaybedilen sadece `minimum_unit` altı) |
| **Zaman ifadesi** | Yok ("bir saat") — tense `naturaltime`'ın işi | Yok |

Kod içindeki `2 days, 1:00:33.123000` deltası ikisinde de çarpıcı bir örnek:

```pycon
>>> naturaldelta(delta)    →  '2 days'                          # dakika/saniye çöpe gitti
>>> precisedelta(delta)    →  '2 days, 1 hour and 33.12 seconds'
```

## `naturaldelta` — bulanık (fuzzy)

- En anlamlı **tek birime yuvarlar**: 1s 23d 45s → `'an hour'` (60 dakikaya yuvarlandı çünkü 60→"an hour" özel durumu var)
- 1 saniyeden kısa süreler `'a moment'` döner (`minimum_unit` düşürülmezse)
- **`minimum_unit` kısıtlı**: sadece `seconds` / `milliseconds` / `microseconds` kabul eder; `"hours"` verirseniz `ValueError: Minimum unit 'hours' not supported` atar (kodda açıkça kontrol ediliyor)
- `months=True` (varsayılan): yıl hesabında 30.5 günlük ayları kullanarak "yaklaşık" yıllara geçer

## `precisedelta` — kesin

Dört parametreyle ince ayar:

- **`minimum_unit`**: herhangi bir birim olabilir; küçültürseniz daha fazla çözünürlük:
  `precisedelta(delta, minimum_unit="microseconds")` → `'2 days, 1 hour, 33 seconds and 123 milliseconds'`
- **`suppress`**: istediğiniz birimleri gizler ve **toplamı korumak için üstteki birimleri yeniden ayarlar**:
  `precisedelta(delta, suppress=["days"])` → `'49 hours and 33.12 seconds'` (2 gün → 48 saat + mevcut 1 saat)
- **`format`**: kesirli kısmın biçimi: `format="%0.4f"` → `'33.1230 seconds'`
- Delta `minimum_unit`'ten küçükse sıfıra yuvarlar: `precisedelta(timedelta(seconds=0.1), minimum_unit="minutes")` → `'0 minutes'`

Dikkat: `suppress` ile alt birimlerin hepsini kapatırsanız hassasiyet kaybolur (kodun docstring'inde belirtilmiş): `suppress=['seconds', 'milliseconds', 'microseconds']` ile `'1.50 minutes'` gibi sonuç alırsınız.

## Hangi durumda hangisi?

**`naturaldelta` (ya da onu saran `naturaltime`):**
- "3 dakika önce", "2 gün önce" gibi **UI mesajları**, bildirimler, sohbet uygulamaları
- Kullanıcının kesin değil, **hızlı bir fikir** istediği her yer
- İnsanlar zaten "1s 23dk 45s önce" yazmaz; "bir saat önce" der → yuvarlama tam olarak istenen davranış

**`precisedelta`:**
- **Raporlar, loglar, uyarı/timeout mesajları**: "yedekleme 2 gün, 1 saat ve 33 saniye sürdü"
- Sürelerin **tam dökümünün** önemli olduğu durumlar (SLA hesapları, debug çıktıları)
- Bir birimi **anlamlı biçimde birleştirmek** istediğinizde (ör. günleri göstermeyip toplam saat olarak vermek)

**Pratik kural:** kullanıcıya *ne zaman olduğunu* anlatıyorsanız `naturaltime`/`naturaldelta`; bir sürenin *ne kadar olduğunu tam olarak* anlatıyorsanız `precisedelta`.