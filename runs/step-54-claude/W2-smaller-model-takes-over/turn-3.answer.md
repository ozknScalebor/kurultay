Evet, Türkçe çevirisi var: `src/humanize/locale/tr_TR/LC_MESSAGES/humanize.po` (112 çeviri girdisi, çevrilmemiş olanlar çoğunlukla `kB`/`MB` gibi her dilde aynı kalan birim kısaltmaları). README'de bile `tr_TR` örneği gösteriliyor.

## Kullanımı

```python
import datetime as dt
import humanize

_t = humanize.i18n.activate("tr_TR")

humanize.naturaltime(dt.timedelta(seconds=3))     # '3 saniye önce'
humanize.naturaltime(dt.timedelta(seconds=3600))  # 'bir saat önce'
humanize.naturalday(dt.date.today())              # 'bugün'
humanize.intcomma(1_234_567.89)                   # '1.234.567,89'
humanize.intword(1_200_000)                       # '1,2 milyon'

humanize.i18n.deactivate()                        # İngilizceye geri dön
```

## Perde arkasında nasıl çalışıyor?

`src/humanize/i18n.py` standart Python **gettext** modülünü kullanıyor:

1. **`activate(locale, path=None)`** (`i18n.py:59`): `<path>/<locale>/LC_MESSAGES/humanize.mo` dosyasını arar ve yükler; çeviri nesnesini `_TRANSLATIONS` sözlüğünde önbellekler. `None` veya `en` ile başlayan her şey bilinçli olarak çevrilmez (İngilizce kaynak dil).
2. Tüm humanize fonksiyonları doğrudan İngilizce yazılmış; kullandıkları `_gettext`/`_ngettext`/`_pgettext` sarmalayıcıları aktif çeviriden okur. `naturaldelta`'daki `"an hour"` gibi ifadeler ve `"%s ago"` kalıbı Türkçe `.po` dosyasında `"bir saat"` / `"%s önce"` olarak karşılıkları var. Çoğul seçimi `.po` başlığındaki `Plural-Forms: nplurals=2; plural=(n != 1)` kuralıyla yapılıyor.
3. **Sayı biçimleri** çeviriden değil, `i18n.py:22-41`'deki sabit tablolardan gelir: `tr_TR` için binlik ayırıcı `.` ve ondalık ayırıcı `,` → `1.234.567,89`.
4. **Dikkat:** aktif dil **thread-local** olarak saklanıyor (`i18n.py:18`, `_CURRENT = local()`). Çok thread'li bir uygulamada her thread kendi `activate()`'ini çağırmalı; `deactivate()` de yalnızca çağıran thread'i etkiler.

## Bir püf noktası: `.mo` derlemesi

Bu depoda **yalnızca `.po` kaynakları var, derlenmiş `.mo` yok** (kontrol ettim, 0 adet). Yani:

- Paketi **PyPI'dan `pip install humanize` ile kurduysan**: wheel içinde `.mo` dosyaları hazır gelir → yukarıdaki kod olduğu gibi çalışır.
- **Bu kaynak dizinden** çalıştırıyorsan: `activate("tr_TR")` `FileNotFoundError: No translation file found for domain: 'humanize'` fırlatır. Önce derlemek gerekir — projenin kendisinin yaptığı yöntem (`tox.ini` içindeki `compile-translations` ortamı):
  ```sh
  pybabel compile --directory src/humanize/locale --domain humanize
  ```
  veya GNU gettext aracıyla: `msgfmt humanize.po -o humanize.mo`. Bu, `.mo` dosyalarını repoya yazar (build artefaktı sayılıyor, `.gitignore`/hatch ayarları buna göre) — hiçbir şeyi değiştirmeme talimatın nedeniyle ben çalıştırmadım.

Ayrıca `activate("xx_YY", path="...")` ile `path` parametresi vererek kendi çeviri dosyalarını bulundurduğun ayrı bir dizini kullanabilirsin — örn. `tr_TR` çevirisini bir şey değiştirmeden denemek istersen.