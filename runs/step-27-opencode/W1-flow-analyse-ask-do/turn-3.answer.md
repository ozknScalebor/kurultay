## Evet, Türkçe çevirisi var

`src/humanize/locale/tr_TR/LC_MESSAGES/humanize.po` (457 satır, Emre Çintay ve Furkan Kalkan tarafından çevrilmiş). Zaman ifadeleri çevrilmiş durumda: `"a minute" → "bir dakika"`, `"%d seconds" → "%d saniye"` vb. Dosya boyutu birimlerinin (kB, MB...) çevirisi bilinçli olarak boş — birimler evrensel.

## Yerelleştirme nasıl çalışıyor (`src/humanize/i18n.py`)

Standart **gettext** tabanlı:
1. `humanize.i18n.activate("tr_TR")` → paket içinden `locale/tr_TR/LC_MESSAGES/humanize.mo` yüklenir ve önbelleğe alınır.
2. Seçim **thread-local**dir (`threading.local`, i18n.py:18) — her thread kendi yerelini seçmelidir.
3. Modüllerdeki dizgeler `_gettext`/`_ngettext`/`_pgettext` üzerinden `get_translation()` ile çevrilir.
4. `activate(None)` veya `"en"` ile başlayan her yerel adı → çeviri yok (İngilizce).
5. `deactivate()` → varsayılana (İngilizce) döner.

Sayı ayraçları gettext'ten bağımsız, i18n.py:22-41'deki iki küçük sözlükten gelir; `tr_TR` için binlik ayracı `"."`, ondalık `","`.

## Kullanım

```pycon
>>> import humanize, datetime as dt
>>> _t = humanize.i18n.activate("tr_TR")
>>> humanize.naturaltime(dt.timedelta(seconds=3))
'3 saniye önce'
>>> humanize.intcomma(1_234_567.89)
'1.234.567,89'
>>> humanize.intword(1_200_000)
'1,2 milyon'
>>> humanize.i18n.deactivate()
```

Kendi çevirilerinizi kullanmak için: `activate("xx_XX", path="/çeviri/klasörünüz/")`.

## Tek dikkat noktası

Git deposunda sadece `.po` (kaynak) var; gettext'in okuduğu `.mo` derlenmiş dosya bir build artifact'tir (`pyproject.toml`'da `build.artifacts = ["*.mo"]`; tox bunu `compile-translations` ortamında `pybabel compile` ile üretir). **PyPI'dan kurduğunuzda `.mo` wheel içinde gelir, hiçbir şey yapmanız gerekmez.** Ama bu repoyu yerelden doğrudan çalıştıracaksanız önce derlemeniz gerekir — makinede `pybabel`/`msgfmt` yoksa kurulum sizin tarafınızdan yapılmalı.