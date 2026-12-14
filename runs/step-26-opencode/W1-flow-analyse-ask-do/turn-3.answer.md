Evet, Türkçe çevirisi var: `src/humanize/locale/tr_TR/LC_MESSAGES/humanize.po` ("bir saniye", "bir yıl", "1 milyon" gibi).

## Kullanımı

```pycon
>>> import humanize
>>> humanize.activate("tr_TR")     # İngilizce'ye dönmek için: deactivate()
>>> humanize.naturaldelta(timedelta(seconds=3600))
'bir saat'
>>> humanize.intword(1_200_000)
'1,2 milyon'
>>> humanize.intcomma(1234567)
'1.234.567'
```

`tr_TR` aktifken binlik ve ondalık ayraçları da Türkçe olur (`.` ve `,` — src/humanize/i18n.py:22-41'deki haritalar).

## Yerelleştirme nasıl çalışıyor

1. **gettext tabanlı**: Modüllerde metinler `_("...")`, `_ngettext(...)` ile işaretlenir; `activate` bunları çevrilmiş karşılıklara bağlar (src/humanize/i18n.py:59).
2. **Konu başına (thread-local)**: Aktivasyon `threading.local` üzerinden tutulur (i18n.py:18) — her thread kendi dilini seçebilir.
3. **`en` ile başlayan her dil çevirisiz** İngilizce'ye düşer (i18n.py:78); `activate(None)` = `deactivate()`.
4. **`.po` → `.mo`**: Repoda sadece kaynak `.po` var; derlenmiş `.mo` dosyaları `scripts/update-translations.sh:23`'teki `msgfmt` ile üretilip PyPI paketine dahil ediliyor (pyproject.toml:55).

## Dikkat

Kaynak koddan (git clone) çalıştırıyorsanız `tr_TR/LC_MESSAGES/humanize.mo` derlenmemiş olabilir; `activate("tr_TR")` o durumda `FileNotFoundError` verir. Çözüm: `msgfmt humanize.po -o humanize.mo` ile derlemek veya `pip install humanize` ile PyPI paketini kullanmak (wheel'de `.mo` hazır gelir).