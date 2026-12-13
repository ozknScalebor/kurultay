Evet, Türkçe çevirisi var: `src\humanize\locale\tr_TR\LC_MESSAGES\humanize.po`. Zaman birimleri (`"3 dakika"`, `"%s önce"`, `"şimdi"`, `"bugün"`, `"yarın"`, `"dün"`), sayı isimleri (`"bir"`, `"iki"`...) ve ayraçlar çevrilmiş; sadece KB/MB gibi dosya boyutu son ekleri bilerek boş (evrensel).

### Kullanım

```pycon
>>> import humanize
>>> _t = humanize.i18n.activate("tr_TR")
>>> humanize.naturaltime(dt.timedelta(seconds=3600))
'bir saat önce'
>>> humanize.intcomma(1_234_567.89)
'1.234.567,89'          # binlik ayracı '.', ondalık ','
>>> humanize.intword(1_200_000)
'1,2 milyon'
>>> humanize.i18n.deactivate()   # geri dön
```

### Mekanizma nasıl çalışıyor? (`src\humanize\i18n.py`)

- Standart Python **gettext** altyapısı: `.po` (kaynak çeviri) → `msgfmt` ile `.mo` (derli binary) → `gettext.translation("humanize", path, ["tr_TR"])` yükler
- `activate(locale, path=None)`: varsayılan olarak paketin kendi `locale\` klasörüne bakar; kendi çeviriniz için `path` verebilirsiniz
- Durum **thread-local** (`threading.local`, i18n.py:18): her thread kendi yerelini seçer, global etki yok
- `en` ile başlayan her şey + `None` = çeviri yok (İngilizce)

### Önemli ayrıntı

Bu repoda `.mo` dosyaları **yok** (`.gitignore`'lu build çıktısı; PyPI wheel'ine derlenerek girer). Yani:
- **`pip install humanize` ile kurduysanız:** `activate("tr_TR")` kutudan çıkar
- **Bu repo içinde (source) çalıştırıyorsanız:** önce derlemeniz gerekir — `tox -e compile-translations` veya `msgfmt` (gettext araçları) ile, aynen testlerin yaptığı gibi (`tests\test_i18n.py:41`). Derlenmezse `activate` `FileNotFoundError` fırlatır