Türkçe çevirisi mevcut. Pekiştirmek için kontrol ettim: `src/humanize/locale/tr_TR/LC_MESSAGES/humanize.po` (çevirmenler: Emre Çintay 2017, Furkan Kalkan 2023) – "bir saniye/dakika/saat/gün/ay/yıl", "%s önce/sonra", "şimdi", "bugün", "yarın", "dün", sayı adları "sıfır"–"dokuz", sıra ekleri "1." biçiminde "." olarak çevrili. Dosya boyutu birimleri (kB, MB) bilinçli olarak çevrilmemiş.

## Yerelleştirme nasıl çalışıyor

- gettext tabanlı (`i18n.py`): kaynak kodda tüm çıktılar `_()` / `_ngettext()` ile işaretli; çalışma anında aktif katalogdan çevrilir.
- `humanize.i18n.activate("tr_TR")` → `locale/tr_TR/LC_MESSAGES/humanize.mo` dosyasını yükler ve **thread-local** saklar (her thread farklı dil seçebilir). `deactivate()` İngilizceye döndürür.
- Sayı ayraçları ayrı tablodan gelir (`i18n.py:22-41`): tr_TR → binlik `"."`, ondalık `","` (yani `intcomma(1_234_567.89)` → `'1.234.567,89'`).
- `activate`'e `path=` parametresiyle kendi katalog dizininizi de verebilirsiniz.

## Yapmanız gereken

PyPI'dan kurduysanız (wheel içinde derlenmiş `.mo` var) hiçbir şey – doğrudan:

```pycon
>>> import humanize, datetime as dt
>>> _t = humanize.i18n.activate("tr_TR")
>>> humanize.naturaltime(dt.timedelta(seconds=3))
'3 saniye önce'
>>> humanize.intcomma(1_234_567.89)
'1.234.567,89'
>>> humanize.i18n.deactivate()
```

Bu repo gibi kaynak checkout'ta ise `.mo` dosyaları git'te tutulmuyor (paketi derlerken üretiliyor, `pyproject.toml:55`), bu yüzden gettext'in istediği `.mo`'yu bir kez derlemeniz lazım:

```sh
msgfmt -o src/humanize/locale/tr_TR/LC_MESSAGES/humanize.mo src/humanize/locale/tr_TR/LC_MESSAGES/humanize.po
```

(aşağı yukarı `scripts/update-translations.sh`'ın yaptığı da bu; `msgfmt` için gettext araçları kurulu olmalı). Derlemezseniz `activate("tr_TR")` `FileNotFoundError: No translation file found for domain: 'humanize'` fırlatır.