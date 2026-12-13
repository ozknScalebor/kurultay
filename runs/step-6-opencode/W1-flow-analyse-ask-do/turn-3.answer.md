Evet, Türkçe çevirisi var: `src/humanize/locale/tr_TR/LC_MESSAGES/humanize.po` — "bir dakika", "milyon", "sıfır" gibi çeviriler ve binlik ayraç olarak "." tanımlı.

## Nasıl çalışıyor?
1. Modüllerdeki tüm çıktı metinleri `i18n.py`'deki gettext sarmalayıcılarından geçer (`_gettext`, `_ngettext`, `_pgettext`).
2. `activate()` seçilen dilin `.po`'dan derlenmiş `.mo` dosyasını yükler ve **thread-local** olarak aktif eder — her thread kendi dilini seçebilir, diğerlerini etkilemez. `deactivate()` veya `activate("en_*")` İngilizceye döner.

## Kullanımı
```python
import humanize
import datetime as dt

humanize.i18n.activate("tr_TR")          # dil kodu: tr_TR ("tr" değil)
humanize.naturaltime(dt.timedelta(minutes=1))  # 'bir dakika önce'
humanize.intcomma(1_234_567.89)          # '1.234.567,89'
humanize.intword(1_200_000)              # '1,2 milyon'
humanize.i18n.deactivate()               # İngilizceye dön
```

İki dikkat noktası:
- **Dizin adı `tr_TR`** olduğundan `activate("tr")` çalışmaz, `"tr_TR"` geçmelisiniz.
- Depoda yalnızca `.po` var; derlenmiş `.mo` PyPI paketiyle gelir ama **yeni klonlanmış kaynak koddan** çalıştıracaksanız önce derlemeniz gerekir (`scripts/update-translations.sh`, `msgfmt` ister) veya `pip install -e .` sonrası derlenmiş katalog gerekir.

Kendi çevirilerinizi eklemek/değiştirmek isterseniz `activate("tr_TR", path="...")` ile kendi `.mo` dizininizi de gösterebilirsiniz.