**Kısa fark:** `naturaldelta` **yaklaşık/fuzzy**, `precisedelta` **kesin/bileşenli** çıktı verir.

### `naturaldelta` — tek kaba birim
Zaman farkını anlamı koruyacak **tek bir birime yuvarlar**:
```pycon
>>> naturaldelta(timedelta(seconds=3603))
'1 hour'          # 3603 sn ≈ 1 saat
>>> naturaldelta(timedelta(days=45))
'2 months'        # aylar ~30.5 gün kabul edilir
```
Amaç "insan gibi konuşmak": `months=False` ile ayları atlar, `minimum_unit` ile alt sınırı değiştirir (`"a moment"`, `"4 milliseconds"` vb.).

### `precisedelta` — birden fazla kesin birim
Farkı **bileşenlerine ayırıp hiç kayıp yapmadan** yazar:
```pycon
>>> precisedelta(timedelta(seconds=3633, days=2, microseconds=123000))
'2 days, 1 hour and 33.12 seconds'
```
Ekstra kontrol parametreleri:
- `minimum_unit`: milisaniye/mikrosaniye gibi küçük birimler de seçilebilir (`naturaldelta`'da sadece saniye-altı birimlere izin var)
- `suppress=["days"]`: istenen birimleri gizler, süreyi diğer birimlere taşır → `'49 hours and 33.12 seconds'`
- `format="%0.4f"`: kesirli kısmın biçimini belirler

### Hangisi ne zaman?
| Durum | Kullan |
|---|---|
| "3 dakika önce", feed/timestamp gösterimi | `naturaldelta` / `naturaltime` |
| Kullanıcının "yaklaşık" anlaması yeterli | `naturaldelta` |
| Süre raporu, test süresi, log analizi, zamanlama ölçümü | `precisedelta` |
| Birimleri gizleyip yeniden dağıtmak (ör. günleri saate çevirmek) | `precisedelta(suppress=...)` |

Kaynak: `src\humanize\time.py:94` (`naturaldelta`) ve `src\humanize\time.py:476` (`precisedelta`).