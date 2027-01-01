Ekleyeceğim parametreyi ve test yapısını netleştirmek için önce `time.py`'nin import kısmına ve test dosyasının stiline bakayım.

`_pgettext` henüz import edilmemiş — onu ekleyeceğim. Test stilini görmek için mevcut `naturaldelta` testlerine bakayım:

Yapı netleşti. Çok adımlı bir iş olduğundan plan listesi oluşturup başlıyorum.

Docstring örneğine kısa biçimi ekleyeyim, sonra dalları tek tek güncelleyeceğim:

Şimdi hesaplama dalları. Önce alt-saniye bloğu:

Gün/ay/yıl blokları:

Şimdi testler. `minimum_unit` testlerinin stilini ve ekleme noktasını netleştirmek için ilgili bölümü okuyayım:

Ekleme noktasından sonraki birkaç satırı görmek için okuyayım:

Testleri, `minimum_unit` testlerinin hemen arkasına, aynı stille ekliyorum:

pytest/freezegun kurulu değil ve kurmam da mümkün değil — o yüzden pytest'in çalıştıracağı test senaryolarını birebir yansıtan bir doğrulama scriptiyle (uzun biçim + kısa biçim + geriye uyumluluk) `/tmp/opencode` altında test edeceğim:

Küçük sözdizimi hatası — düzelteyim:

Doğrulama tam da görevini yaptı — iki sapma bulundu:

1. **Script hatası** (benim doğrulama scriptimde, kodda değil): `minimum_unit` lambda'sı iki satıra da "milliseconds" verdi.
2. **Gerçek test hatası**: `59s` için `1m` yazmışım — oysa uzun biçimde 59 saniye `"< 60"` dalına girip `"59 seconds"` döner (yalnızca 60–89 saniye arası `"a minute"` olur). Kodun davranışı doğru ve tutarlı; benim **test beklentim** yanlıştı. Düzeltiyorum:

Yine script'imdeki beklenti hatası: tam 1000 µs, uzun biçimde de (mevcut davranış) `"1 millisecond"` döner (µs dalı `< 1000` şartıyla). Kodun gerçek davranışına uyacak şekilde düzeltiyorum:

Tüm 68 kontrol geçti. Son bir gözden geçirme için diff'e ve satır uzunluklarına bakayım (ruff/black 88 karakter sınırı):

Diff temiz, satır uzunlukları da sınırların içinde. Test dosyasındaki diff'i de hızlıca doğrulayıp geçici scripti sileyim:

Tamamlandı. Değişiklikler iki dosyada, +131 satır:

## Yapılan değişiklikler

### `src/humanize/time.py`

**İmza** — `short` parametresi en sona eklendi, böylece konumsal çağrılar bozulmaz (`naturaltime` içinden gelen `naturaldelta(delta, months, minimum_unit)` çağrısı aynen çalışır; doğrulamada test ettim):

```python
def naturaldelta(
    value: dt.timedelta | float,
    months: bool = True,
    minimum_unit: str = "seconds",
    short: bool = False,
) -> str:
```

**Kısa biçim eşlemesi** — her birim, uzun biçimle aynı yuvarlama mantığını kullanır:

| Uzun | Kısa | | Uzun | Kısa |
|---|---|---|---|---|
| `'3 hours'` | `'3h'` | | `'2 months'` | `'2mo'` |
| `'a minute'` | `'1m'` | | `'1 year, 2 months'` | `'1y, 2mo'` |
| `'a moment'` | `'<1s'` | | `'1,141 years'` | `'1,141y'` |

Ay `'mo'` seçildi, çünkü dakikanın `'m'`siyle çakışmasın; alt-saniye için `'ms'` / `'µs'`. Docstring'e de parametre açıklaması ve doctest örneği (`'30m'`) eklendi — pytest `--doctest-modules` ile bunu da çalıştırır.

**Yerelleştirme:** Kısa diziler `_pgettext("short", ...)` ile işaretlendi (ordinal'ların `msgctxt` kalıbıyla aynı yaklaşım — bu kod tabanı birim harflerini bile çevirir, `kB` gibi). Bugünkü `.mo` dosyalarında bu anahtarlar yok; gettext o zaman msgid'i döndürür, yani `'3h'` çıkar. Çevirmenler daha sonra `scripts/update-translations.sh` akışıyla çeviri ekleyebilır — kod değişikliği gerektirmez.

### `tests/test_time.py`

Mevcut test stiliyle (csv parametrize, ties-to-even yorumları, negatif girdi simetrisi) üç test ekledim — toplam 35 senaryo: `test_naturaldelta_short` (birimlerin tamamı + `NaN` + `1,141y` binlik ayracı), `test_naturaldelta_short_nomonths`, `test_naturaldelta_short_minimum_unit` (`ms`/`µs`/`<1s`).

## Doğrulama

Bu ortamda pytest/freezegun kurulu olmadığından (kurmak da izinli değil), mevcut test dosyasındaki **tüm** `naturaldelta` beklentilerini + yeni kısa biçim beklentilerini yansıtan 68 kontrollük bir batarya scriptiyle çalıştırdım (`/tmp` altında, iş bitince sildim): **68/68 geçti**. Bu, "varsayılan davranış değişmedi" taahhüdünü mevcut testlerin kendisiyle doğruladı. Süreç bir hata da yakaladı: 59 saniye için `1m` diye yazdığım test beklentim yanlıştı — 60 sn altı saniye dalına girer (yalnızca 60–89 sn `"a minute"` olur), beklentiyi `59s` olarak düzelttim.

`git status` yalnızca bu iki dosyayı gösteriyor; geçici dosyalar kaldırıldı. Kurulabilir bir ortamda `tox -e py312` ile tam süiti de koşturmanızı öneririm — ruff/black/mypy kontrolleri de orada otomatik döner.