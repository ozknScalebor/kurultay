Evet, Türkçe çevirisi var: `src\humanize\locale\tr_TR\LC_MESSAGES\humanize.po` ("3 saniye önce", "milyon", "bir saniye" gibi çeviriler içeriyor; testleri de var — tests\test_i18n.py:99-102).

**Nasıl çalışıyor:** gettext tabanlı. Kaynak kodda string'ler `_()`, `_ngettext()`, `_pgettext()` ile işaretlenir. `humanize.i18n.activate("tr_TR")` çağrıldığında katalog yüklenir ve **thread başına** ayarlanır (src\humanize\i18n.py:59-95); `deactivate()` ile İngilizce'ye dönülür. Sayı biçimlendirme de etkilenir: `intcomma`/`intword` binlik/ondalık ayırıcıları aktif locale'den alır.

**Kullanım:**
```python
import humanize
humanize.i18n.activate("tr_TR")
humanize.naturaltime(dt.timedelta(seconds=3))   # '3 saniye önce'
humanize.intcomma(1_234_567.89)                 # '1.234.567,89'
humanize.intword(1_200_000)                     # '1,2 milyon'
humanize.i18n.deactivate()
```

**Önemli ayrıntı:** Depoda sadece `.po` var, derlenmiş `.mo` yok. PyPI'dan kurarsanız `.mo` pakete dahildir; ama bu repodan (kaynaktan) çalıştırıyorsanız önce derlemeniz gerekir, yoksa `activate("tr_TR")` `FileNotFoundError` fırlatır:
- `tox -e compile-translations` (pybabel kullanır; tox.ini:53-58), veya
- GNU gettext araçlarıyla `msgfmt` (scripts\update-translations.sh bunu yapıyor, ama aynı zamanda xgettext/msgmerge de çalıştırır).

`activate`'in `path` parametresiyle kendi çeviri dizininizi de gösterebilirsiniz. (Not: `msgfmt`/`pybabel` bu bilgisayarda kurulu olmayabilir; kurulum size ait.)