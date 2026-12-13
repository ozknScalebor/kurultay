Evet, Türkçe çevirisi var ve tam çevrilmiş durumda: `src\humanize\locale\tr_TR\LC_MESSAGES\humanize.po` (Emre Çintay 2017, Furkan Kalkan 2023).

## Kullanım

```pycon
>>> import humanize, datetime as dt
>>> _t = humanize.i18n.activate("tr_TR")
>>> humanize.naturaltime(dt.timedelta(seconds=3600))
'bir saat önce'
>>> humanize.naturaldelta(dt.timedelta(days=45))
'1 ay, 14 gün'
>>> humanize.intword(1_200_000)
'1,2 milyon'
>>> humanize.intcomma(1_234_567.89)      # ayraçlar da Türkçe'ye döner
'1.234.567,89'
>>> humanize.i18n.deactivate()           # İngilizce'ye geri döner
```

## Nasıl çalışıyor (i18n.py)

1. **gettext tabanlı** – Tüm kullanıcıya görünen string'ler koddaki İngilizce kimlikler: `_("a moment")`, `_ngettext("%d second", "%d seconds", n)` (time.py, number.py, filesize.py).
2. **`activate(locale)`** (i18n.py:59) – `gettext.translation("humanize", path, [locale])` ile `locale\<dil>\LC_MESSAGES\humanize.mo` kataloğunu yükler, `_TRANSLATIONS` sözlüğünde önbelleğe alır. `None` veya `"en*"` geçerseniz çeviri kapanır.
3. **Thread-local** – Aktif dil `threading.local` üzerinde tutulur (i18n.py:18); her iş parçacığının kendi dili olur, global durum değişmez.
4. **Sayı ayraçları** – `_THOUSANDS_SEPARATOR` / `_DECIMAL_SEPARATOR` sözlüklerinde `tr_TR: "."` / `","` tanımlı (i18n.py:22-41); `intcomma`, `intword`, `precisedelta` bunları kullanır.
5. **Türkçe katalogda ne var** – zaman birimleri (saniye/dakika/saat/gün/ay/yıl), "bugün/dün/yarın/şimdi", "%s önce/%s sonra", sayı adları (milyon, milyar, trilyon...), ordinal ekleri (`"st" → "."`), `%s ve %s` bağlacı.

## Önemli uyarı: `.mo` derlemesi

Bu kaynak checkout'ta derlenmiş `.mo` dosyası **yok** (git'e dahil değil, build artifact – pyproject.toml:55). Bu durumda `activate("tr_TR")` `FileNotFoundError` fırlatır. Testler de bu yüzden atlanıyor ("Generate .mo with tox -e compile-translations").

- **pip ile kurulu pakette sorun yok** – `.mo` dosyaları wheel içinde gelir, kutudan çalışır.
- **Bu checkout'ta önce derleyin**: `tox -e compile-translations` (içinde `pybabel compile` çalışıyor, tox.ini:58) veya gettext araçları varsa `msgfmt`.