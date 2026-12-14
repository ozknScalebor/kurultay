İki fonksiyonun docstring'lerini ve davranışlarını kaynak koddan doğrulayayım.

`naturaldelta`'nın aylar/yıllar kısmını da okuyayım, tam emin olamam.

Şimdi net. İkisi de aynı girdiyi alır (`timedelta` veya saniye cinsinden sayı) ama amaçları farklı:

## Kısa özet

| | `naturaldelta` | `precisedelta` |
|---|---|---|
| Yaklaşım | Bulanık — **tek birime** yuvarlar | Hassas — **tüm bileşenleri** listeler |
| Çıktı örneği | `'2 days'` | `'2 days, 1 hour and 33.12 seconds'` |
| `minimum_unit` | Yalnız `'seconds'`, `'milliseconds'`, `'microseconds'` (başkası `ValueError`) | `'years'`'dan `'microseconds'`'a kadar her birim |
| Ek kontroller | `months=True/False` (ay hesabı: 30.5 gün) | `suppress` (birim gizleme) + `format` (kesirli biçim) |
| İnsanca yumuşatma | Var: `'a moment'`, `'a second'`, `'an hour'` | Yok, sayısal ve kesin |

## Davranış farkı

Aynı delta için (`src/humanize/time.py:94` ve `time.py:476`):

```pycon
>>> import datetime as dt
>>> delta = dt.timedelta(seconds=3633, days=2, microseconds=123000)

>>> naturaldelta(delta)
'2 days'                                  # 1 saat 33 sn yuvarlanıp atıldı

>>> precisedelta(delta)
'2 days, 1 hour and 33.12 seconds'
```

`naturaldelta` "insanın algısına yeterli" en büyük birime yuvarlar (`dt.timedelta(hours=25)` → `'a day'`). `precisedelta` ise süreyi kaybetmeden yıl → ay → gün → saat → dakika → saniye → ms → µs hiyerarşisinde parçalar.

`precisedelta`'nın iki gücü:

```pycon
>>> precisedelta(delta, minimum_unit="microseconds")
'2 days, 1 hour, 33 seconds and 123 milliseconds'

>>> precisedelta(delta, suppress=["days"])       # günleri saate çevirir
'49 hours and 33.12 seconds'

>>> precisedelta(delta, format="%0.4f")
'2 days, 1 hour and 33.1230 seconds'
```

## Hangisi ne zaman?

- **`naturaldelta`** (ya da tense ekleyen `naturaltime`): kullanıcıya gösterilen kısa, sohbet-dili mesajlar için — "3 dakika önce güncellendi", "dosya 2 gün önce değişti". Yuvarlama burada bir özellik, kusur değil.
- **`precisedelta`**: sürenin kendisi önemli olduğunda — log/raporlama, benchmark/kronometre çıktısı, "işlem 1 gün, 3 saat ve 12.5 saniye sürdü", kalan süre göstergeleri. Bileşen bazlı gösterim veya `suppress` ile birimi yeniden ölçekleme gerekiyorsa tek seçenek bu.

Pratik kural: *"yaklaşık ne kadar?"* sorusuysa `naturaldelta`, *"tam olarak ne kadar?"* sorusuysa `precisedelta`. İkisi de yerelleştirilmiştir (`activate("tr_TR")` ile Türkçe çıkarır) ve süre eklemez; "ago/hence" için `naturaltime`'ı kullanmak gerekir.