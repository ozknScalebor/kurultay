Türkçe yerelleştirme durumunu kod ve çeviri dosyalarından teyit edeyim.

Türkçe çevirinin içeriğine bakıp (90 çeviri girdisi var, hepsi tamamlanmış) canlı bir demo hazırlayayım. Önce `.po` dosyasındaki örnek çevirileri göreyim:

Çoğul çevirileri de göreyim:

`msgstr` satırları Türkçe olduğu için filtreleme dışında kalmış. Dosyanın ilgili bölümünü doğrudan okuyayım:

Devamını okuyayım (zaman birimleri ve büyük sayı adları):

Türkçe çeviri tam ama kritik bir nokta var: repoda **derlenmiş `.mo` dosyası yok** (sadece `.po` kaynağı var). `precisedelta`'nın ayraç davranışını da teyit edip canlı demo hazırlayayım:

Şimdi canlı demo için gereken adımları sırayla yapayım: önce `babel` kurulumu (`.mo` derlemek için; proje zaten tox'ta babel kullanıyor), sonra `tr_TR` kataloğunu **geçici dizine** derleyeceğim (proje dosyalarına dokunmamak için):

Ağ erişimi yok (pip proxy 403), bu yüzden `babel` kuramıyorum. Sorun değil — projenin çalışma ağacına hiç dokunmadan, **%TEMP% altına** minik bir msgfmt-benzeri derleyici ile `.mo` üretip gerçek `gettext` akışıyla demo yapacağım. Önce `intcomma`'nın ayraç kullanımını da teyit edeyim:

Şimdi demo: `.po`'yu ayrıştırıp geçici dizine `.mo` derleyecek, önce varsayılan yolla (başarısızlık örneği), sonra derlenmiş katalogla Türkçe çıktıları gösterecek:

Komutun sonu eksik kalmış (betik yarım kalmış). Betiği eksiksiz olarak yeniden çalıştırıyorum:

Demo başarılı. Tüm sorularınızın cevabı artık canlı olarak doğrulanmış durumda:

## 1. Türkçe çevirisi var mı? — Evet ✅

`src/humanize/locale/tr_TR/LC_MESSAGES/humanize.po` dosyasında **90 çeviri girdisi var, hiçbiri "fuzzy" değil** (tamamı çevrilmiş; yazarlar: Emre Çintay 2017, Furkan Kalkan 2023). Kapsam:

| Kategori | Örnekler |
|---|---|
| Zaman birimleri | `%d saniye`, `%d dakika`, `%d saat`, `%d gün`, `%d ay`, `%d yıl`, `bir saat`, `bir ay` |
| Görelilik ekleri | `%s ago` → `%s önce`, `%s from now` → `%s sonra`, `now` → `şimdi`, `today` → `bugün`, `yesterday` → `dün` |
| Büyük sayı adları | `bin`, `milyon`, `milyar`, `trilyon`, `katrilyon`... |
| Sayı yazımı | `sıfır`, `bir` ... `dokuz` (`apnumber` için) |
| Sıra ekleri | `3rd` → `3.` (Türkçe biçem, `msgctxt` ile eril/dişil her ikisi) |
| Birleştirme | `%s and %s` → `%s ve %s` (teoride; aşağıdaki nota bakın) |
| Dosya boyutu ekleri | `kB`, `MB`... bilinçli olarak **çevrilmemiş** (msgstr boş) |

## 2. Yerelleştirme nasıl çalışıyor?

Mimari (`src/humanize/i18n.py`, 207 satır):

1. **Tüm kullanıcıya dönük metinler** modüllerde `_()` / `_ngettext()` (gettext sarmalayıcıları) ile sarılıdır.
2. **`i18n.activate("tr_TR")`**: paketin `locale/` klasöründen gettext kataloğunu yükler ve **thread-local** olarak ayarlar (`_CURRENT = local()` — her iş parçacığının kendi aktif dili var).
3. **`en*` kısayolu**: `en` ile başlayan locale'lerde çeviri yüklenmez (İngilizce zaten msgid'lerin kendisi).
4. **Önbellek**: yüklenen kataloglar `_TRANSLATIONS` sözlüğünde locale başına saklanır.
5. **Sayı ayraçları** gettext'ten değil, `i18n.py`'deki elle tutulan tablolardan gelir — `tr_TR` için binlik `.` ve ondalık `,` tanımlı. Bunları `intcomma` (satır 180-181) ve `intword` (satır 297) kullanır.
6. **`deactivate()`** ile İngilizceye dönersiniz.

## 3. Türkçe çıktı almak için ne gerekli?

**PyPI'dan kurulum yaptıysanız** (`pip install humanize`) — tek adım, `.mo` dosyaları wheel içine paketlenmiş şekilde gelir:

```python
import humanize
humanize.i18n.activate("tr_TR")   # hepsi bu
# ... kullan ...
humanize.i18n.deactivate()        # istersen İngilizceye dön
```

**Bu kaynak kod çalıştırıyorsanız** — kritik nokta şu: repoda yalnızca `.po` kaynağı var, **derlenmiş `.mo` dosyası yok** (`.gitignore`'da `*.mo` excluded; test/paketleme sırasında üretilir). Canlı denememde de gördüm: derlemeden `activate("tr_TR")` → `FileNotFoundError: No translation file found for domain: 'humanize'`. Çözüm:

```bash
pybabel compile --directory src/humanize/locale --domain humanize
# veya: tox -e compile-translations  (tox.ini'de hazır env var)
```

Sonra aynı şekilde `activate("tr_TR")`. Alternatif olarak `activate("tr_TR", path="kendi/locale/dizininiz")` ile kataloğu başka bir yerden de yükleyebilirsiniz (kendi çevirilerinizi eklemek isterseniz bu parametre bunun için).

## 4. Canlı doğrulama sonuçları

`.mo`'yu `%TEMP%` altına derleyip `activate("tr_TR", path=...)` ile çalıştırdım (proje klasörüne **hiç dokunmadım**; babel kurulamadığı için —ortamda internet yok— minik bir msgfmt-benzeri derleyici yazdım, 68 girdi derlendi):

```
naturaldelta(90)     → '2 dakika'
naturaldelta(3633)   → 'bir saat'
precisedelta(...)    → '2 gün, 1 saat ve 33.12 saniye'
naturaltime(3 sn)    → '3 saniye önce'
intcomma(1234567.89) → '1.234.567,89'      ← Türkçe ayraçlar
intword(1200000)     → '1,2 milyon'
apnumber(4)          → 'dört'
ordinal(3)           → '3.'
naturalsize(1M)      → '1.0 MB'
deactivate() sonrası → '2 minutes'
```

## 5. Bilinmesi gereken nüanslar (kod teyitli)

- **`natural_list` çevrilmez**: `lists.py` hiç `i18n` import etmez; `" and "` sabit kodlu. Bu yüzden demo çıktısında `'elma, armut and kiraz'` gördük — Türkçe olsa `'elma, armut ve kiraz'` beklenirdi. Bu bir limitasyon (`.po`'daki `%s ve %s` çevirisi sadece `precisedelta` tarafından kullanılıyor).
- **`naturalday`/`naturaldate` ay adları gettext'ten geçmez**: `strftime("%b %d")` kullanır (time.py:325) — demo `'Jun 05 2007'` döndürdü. Türkçe ay adı için proses düzeyinde `locale.setlocale()` gerekebilir; `tr_TR.po`'da ay adları zaten yok.
- **`precisedelta`'nın kesirli kısmı ve `naturalsize`'ın ondalık noktası** her zaman `.` basar (`%0.2f` printf formatı locale'siz) — `decimal_separator()` sadece `intcomma`/`intword`'de uygulanıyor. Yani `'2 gün, 1 saat ve 33.12 saniye'` (33,12 değil).
- **Thread başına dil**: locale thread-local olduğu için çok iş parçacıklı kodda her thread'de `activate` gerekir.