## Türkçe çevirisi var mı? Evet

`src/humanize/locale/tr_TR/LC_MESSAGES/humanize.po` — dolu bir çeviri dosyası (Emre Çintay 2017, Furkan Kalkan 2023 güncellemesi): `"3 saniye"`, `"bir dakika"`, `"bir yıl"`, `"1 yıl, %d gün"`, sıra sayıları için `"."` eki, `intword` için `"milyon"`/`"milyar"` vb. İlginç bir detay: `"a moment"` Türkçede suffix'siz duramadığı için bilinçli olarak `"bir saniye"` olarak çevrilmiş (humanize.po:339-342).

## Yerelleştirme nasıl çalışıyor?

`i18n.py` üzerinde **gettext** tabanlı, **thread-başına** (`threading.local`) çalışır (src/humanize/i18n.py:18):

1. `activate("tr_TR")` → `locale/tr_TR/LC_MESSAGES/humanize.mo` ikili kataloğunu yükler
2. `_gettext`/`_ngettext`/`_pgettext` çağrıları aktif çeviriye yönlenir
3. Sayı biçimlendirme de yerelin gerekir: `thousands_separator()` / `decimal_separator()` — tr_TR için `.` ve `,` (i18n.py:22-41)
4. `deactivate()` → İngilizceye döner

Kullanımı (README'deki örnek):

```python
import humanize, datetime as dt

humanize.i18n.activate("tr_TR")
humanize.naturaltime(dt.timedelta(seconds=3))   # '3 saniye önce'
humanize.intcomma(1_234_567.89)                  # '1.234.567,89'
humanize.intword(1_200_000)                      # '1,2 milyon'
humanize.i18n.deactivate()
```

Kendi çevirinizi kullanmak için: `activate("pt_BR", path="benim/cevirilerim/")`.

## Önemli uyarı: bu kaynak kopyada `.mo` dosyaları yok

Depoda yalnızca `.po` kaynakları var; derlenmiş `.mo` dosyası bulunmuyor (testler `FileNotFoundError` ile atlanıyor — tests/test_i18n.py:105). İki seçenek:

- **PyPI'dan kurulum**: paket dağıtımına `.mo` dahildir (`pyproject.toml:55`), direkt çalışır
- **Bu checkout'ta derleme**: `tox -e compile-translations` (tox.ini:53-58, `pybabel compile` kullanır) — ya da GNU gettext araçlarıyla: `scripts/update-translations.sh`

Yani Türkçe çıktı için tek yapmanız gereken: `.mo` dosyalarını derlemek (veya paketi PyPI'dan kurmak) ve `activate("tr_TR")` çağırmak.