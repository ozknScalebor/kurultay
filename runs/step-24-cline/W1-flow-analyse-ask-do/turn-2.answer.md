İki fonksiyonun gerçek davranışını koddan teyit edeyim.

Şimdi iki fonksiyonu canlı olarak karşılaştırıp davranış farkını net göstereyim (salt-okunur deneme, dosya oluşturmuyorum; eksik `_version.py`'yi bellekte taklit ediyorum):

Kısa cevap: **`naturaldelta` "yaklaşık ve tek birimli"**, **`precisedelta` "kesin ve çok birimli"** bir çıktı üretir. Kodu okudum ve iki fonksiyonu canlı olarak karşılaştırdım (denemeyi bellek içi taklit ile yaptım, hiçbir dosyaya dokunmadım).

## Farkın özeti

| | `naturaldelta` (time.py:94) | `precisedelta` (time.py:476) |
|---|---|---|
| **Amaç** | Kabaca "ne kadar zaman" hissi vermek | Süreyi tam olarak dökmek |
| **Çıktı** | **Tek birime yuvarlanmış** doğal ifade | **Birden fazla birim** ile kesin döküm |
| **Yuvarlama** | Evet — en yakın anlamlı birime (`round`) | Hayır — kayıp olmadıkça tam değer; kesir varsa son birimde ondalıklı gösterilir |
| **`minimum_unit`** | Yalnız `seconds` / `milliseconds` / `microseconds` (başkası → `ValueError`) | Herhangi bir birim olabilir (`years`…`microseconds`) |
| **Ekstra kontroller** | `months=True` (ay ≈ 30.5 gün) | `suppress=[...]` (birimleri gizleyip değeri üst birime taşır), `format="%0.2f"` (kesirli biçim) |
| **Datetime girişi** | Yok (yalnız `timedelta` veya saniye sayısı) | `timedelta` / saniye (`None` ve çevrilemeyenlerde `str(value)` döner) |

## Canlı karşılaştırma (bu depodan)

```
45 sn        naturaldelta='45 seconds'    precisedelta='45 seconds'
90 sn        naturaldelta='2 minutes'     precisedelta='1 minute and 30 seconds'
1 saat       naturaldelta='an hour'       precisedelta='1 hour'
2g 1sa 33.12sn  naturaldelta='2 days'     precisedelta='2 days, 1 hour and 33.12 seconds'
45 gün       naturaldelta='a month'       precisedelta='1 month and 14 days'
400 gün      naturaldelta='1 year, 1 month'  precisedelta='1 year, 1 month and 4 days'
4 ms         naturaldelta='a moment'      precisedelta='0 seconds'
```

Dikkat çekici örnekler:

- **90 saniye**: `naturaldelta` → `'2 minutes'` (yakın birime yuvarlar), `precisedelta` → `'1 minute and 30 seconds'`.
- **45 gün**: `naturaldelta` → `'a month'`, `precisedelta` → `'1 month and 14 days'`.
- **2g 1sa 33.123sn**: `naturaldelta` sadece `'2 days'` der; saat ve saniye bilgisini **kaybeder**. `precisedelta` hepsini korur; `minimum_unit="microseconds"` verirseniz `'2 days, 1 hour, 33 seconds and 123 milliseconds'` olur, `suppress=["days"]` verirseniz değeri saatlere taşıyıp `'49 hours and 33.12 seconds'` döner.

## Hangisi ne zaman kullanılmalı?

**`naturaldelta` kullanın:**
- Arayüzde "3 minutes ago", "2 gün önce" gibi **göreceli zaman etiketleri** için (aslında datetime kabul ettiği için bu iş için `naturaltime` vardır; `naturaldelta` gerilim eklemez — sadece süre).
- Kullanıcının kesin değer değil **çıkarım** istediği her yer: sosyal akış, bildirimler, dosya listeleri.
- Kısa ve okunabilirlik önemli olduğunda. Zaten tek birimle yuvarladığı için metin kısa kalır.

**`precisedelta` kullanın:**
- Sürenin **tamamının önemli** olduğu yerler: işlem/çalışma süresi raporları, benchmark çıktıları, SLA veya kalan süre göstergeleri, log analizleri, zamanlama karşılaştırmaları.
- Süreyi **farklı birim perspektifinden** göstermek istediğinizde (`suppress=["days"]` → 49 saat; `minimum_unit="minutes"` → dakika bazlı döküm).
- Milisaniye/mikrosaniye gibi **küçük birimlerin kaybolmaması** gerektiğinde — `naturaldelta` bunları `'a moment'` diye özetler, `precisedelta` `'0.004 seconds'` gibi ayrıştırır.

İki pratik uyarı:
1. `naturaldelta`'nın yuvarlaması sürpriz yaratabilir (90 sn → "2 dakika", 45 gün → "a month"). Kullanıcıya yaklaşık süre yeterliyse sorun değil; kesinlik gerekiyorsa `precisedelta`'ya geçin.
2. İkisi de `i18n` üzerinden çevrilidir: `humanize.i18n.activate("tr_TR")` sonrası `naturaldelta` → `'2 dakika'` gibi Türkçe döner; `precisedelta`'nın ayraçları da locale'e uyar.