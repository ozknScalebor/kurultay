Evet, Türkçe çevirisi var: `src\humanize\locale\tr_TR\LC_MESSAGES\humanize.po` (113 kayıt; zaman, sayı ve sıra sayısı çevirileri tam).

## Nasıl kullanılır

```python
import humanize
import datetime as dt

_t = humanize.i18n.activate("tr_TR")
humanize.naturaltime(dt.timedelta(seconds=3))   # '3 saniye önce'
humanize.intword(1_200_000)                     # '1,2 milyon'
humanize.intcomma(1_234_567.89)                 # '1.234.567,89'
humanize.i18n.deactivate()                      # İngilizceye döner
```

## Yerelleştirme nasıl çalışıyor (`src\humanize\i18n.py`)

- **gettext tabanlı:** Kaynaktaki dizeler `_gettext`/`_ngettext`/`_pgettext` ile sarılı (çoğul formlar dahil). `activate()` ilgili yerelin `locale/<kod>/LC_MESSAGES/humanize.mo` kataloğunu yükler.
- **Thread-local:** Ayar her iş parçacığı (thread) için ayrı (`_CURRENT = local()`); `activate(None)` veya `en*` ile başlayan kodlar çeviriyi kapatır.
- **Sayı ayraçları** kataloğa değil, `i18n.py:22-41`'deki sabit tablolara bağlı: `tr_TR` için binlik `.` ve ondalık `,`.
- **Kendi çeviriniz:** `activate("xx_XX", path="...")` ile kendi `.mo` dosyalarınızı kullanabilirsiniz.

## İki önemli not

1. **`.mo` dosyaları repoda yok** (`.gitignore`'da; derleme sürüm/build aşamasında yapılıyor). PyPI'dan kurulumda sorunsuz çalışır, ama kaynak koddan çalıştırırken `FileNotFoundError` alabilirsiniz — `scripts/update-translations.sh` ile `.po`'yu derlemeniz gerekir (`msgfmt`).
2. Konsolum Türkçe karakterleri `�` gösteriyor (kod sayfası uyumsuzluğu) — dosyanın kendisi UTF-8 ve sağlam, görüntüleme sorunu.