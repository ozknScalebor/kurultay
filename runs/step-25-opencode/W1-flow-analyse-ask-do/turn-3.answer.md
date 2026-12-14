## Evet, Türkçe çevirisi var

`src/humanize/locale/tr_TR/LC_MESSAGES/humanize.po` (457 satır, 2017'den beri bakılıyor). Sayı ayırıcıları da i18n.py:29,40'ta sabit tanımlı: binlik `.`, ondalık `,`.

## Kullanımı

```python
import humanize
import datetime as dt

humanize.i18n.activate("tr_TR")                 # bu thread için Türkçe açar
humanize.naturaltime(dt.timedelta(seconds=3))   # '3 saniye önce'
humanize.intword(1_200_000)                     # '1,2 milyon'
humanize.intcomma(1_234_567.89)                 # '1.234.567,89'
humanize.i18n.deactivate()                      # İngilizce'ye döner
```

## Yerelleştirme nasıl çalışıyor (src/humanize/i18n.py)

- Standart **gettext** tabanlı: tüm çıktı metinleri `_gettext`/`_ngettext`/`_pgettext`'ten geçer.
- `activate(locale)` katalogu yükler ve **thread-local** olarak saklar (`_CURRENT = local()`, i18n.py:18) — yani aktivasyon sadece çağıran thread'i etkiler.
- `activate(None)`, `deactivate()` veya `en` ile başlayan her dil → çeviri kapalı (i18n.py:78), varsayılan İngilizce.
- Kendi çeviri dizininiz için: `activate("tr_TR", path="benim/cevirilerim/")`.

## Dikkat: `.mo` dosyaları gerekiyor

Python gettext **derlenmiş binary `.mo`** dosyası ister; repodaki `.po` yeterli değil:

- **PyPI'dan kurulum** (`pip install humanize`): paket içinde `.mo`'lar hazır gelir → yukarıdaki kod doğrudan çalışır. En kolay yol bu.
- **Bu kaynak checkout'tan** çalıştırırsanız: `.mo` gitignored (.gitignore:17) ve bu makinede `msgfmt` (GNU gettext) **yok** — kontrol ettim. Olmadan `activate("tr_TR")` şunu fırlatır: `FileNotFoundError: No translation file found for domain: 'humanize'`. Çözüm: gettext araçlarını kurup `msgfmt -o ...humanize.mo ...humanize.po` ile derlemek ya da `scripts/update-translations.sh`'i çalıştırmak (bash + gettext gerektirir). Kurulumu size bırakıyorum; repoda hiçbir değişiklik yapmadım.