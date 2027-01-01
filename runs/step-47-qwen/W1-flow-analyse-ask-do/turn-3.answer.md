Türkçe çeviri deposunda var (`tr_TR`). Şimdi i18n'in nasıl çalıştığını, `.mo` derleme durumu ve `tr_TR` çevirisinin kapsamını kontrol edeyim.

İyi bulgular geldi: `tr_TR` çevirisi var ama kaynak ağaçta derlenmiş `.mo` dosyası yok (build artifact), ayrıca `msgfmt` bu makinede kurulu değil. Birkaç kontrol daha yapayım: kurulu bir `humanize` var mı, çeviri dosyasında `msgctxt` kullanımı ve çeviri tamamlanma durumu nasıl?

Kurulu bir `humanize` yok, `msgfmt` de yok. Çeviride ~23 boş bırakılmış giriş var — hangileri olduklarına ve gerçek Türkçe çıktıya bakmak için küçük bir doğrulama çalıştırayım: `msgfmt` olmadığı için `.po`yu okuyup `.mo`yu saf Python ile bellek içinde derleyip `/tmp` altından yükleyeceğim (projeye dokunmadan, sonunda geçici dosyayı sileceğim).

Dikkat çekici bir detay: `natural_list` içindeki "and" sabit kodlanmış, i18n kullanmıyor — yani liste çıktısı yerelleştirilmiyor. Şimdi çeviri boşluklarını ve gerçek Türkçe çıktıyı test ediyorum.

Bir hata yaptım: `.mo` derleyicimde `literal()` fonksiyonu `msgid` satırlarındaki açılış tırnağını atlıyordu, bu yüzden 0 giriş derlendi (çıktı İngilizce kaldı). Düzeltip yeniden çalıştırıyorum.

Neredeyse oldu: 89 giriş derlendi ama gettext, başlık girdisini (`charset=UTF-8` bildiren `msgid ""` kaydı) dahil etmediğim için ASCII varsaydı ve Türkçe karakterlerde takıldı. Başlık girdisini de katarak son bir deneme:

Format doğrulamasında bir kontrol takıldı. Kurulu Python'un `gettext.py` kaynak koduna bakıp tam olarak neyi doğruladığını göreyim:

İki bulgu: (1) CPython'un `_parse`'ı son dizginin tam dosya sonunda bitmesini kabul etmiyor (`mend < buflen` katı kontrolü) — dosya sonuna 1 bayt dolgu ekleyeceğim; (2) `msgctxt` işleyişim boş kimlikli sahte girişler üretiyor, onları da ele.

Alıntı: CPython gettext.py, satır 378-383: `if mend < buflen and tend < buflen: ... else: raise OSError(0, 'File is corrupt')`

Türkçe çalışıyor! Ama iki küçük tutarsızlık var ve ikisinin de kaynağı benim geçici derleyicim (kütüphane değil): (1) boş `msgstr`li girişleri de kataloğa koydum — gerçek `msgfmt` bunları atlar, o yüzden `MB` boş dönüp "1.0 " oldu; (2) `msgctxt` bağlamını takip eden `msgid`e taşımıyorum, o yüzden `ordinal` İngilizce kaldı. Doğrusunu doğrulamak için `ordinal` koduna ve `.po`daki karşılığına bakıyorum:

`ordinal` tam da bu yüzden İngilizce kaldı: kod `P_("th" bağlamı)` ile arıyor, benim derleyicim ise bağlamı (`msgctxt "4 (male)"`) kaybediyordu. Son düzeltmeleri yapıp final doğrulamayı çalıştırıyorum:

Tamamlandı — proje hiç değiştirilmedi, geçici `/tmp/hz_tr` klasörü silindi. İşte cevap:

# Evet, Türkçe çeviri var ve çalışıyor ✔

`src/humanize/locale/tr_TR/LC_MESSAGES/humanize.po` (2017'den beri, son güncelleme 2023). 89 girişin **68'i çevrili**; boş bırakılanlar yalnızca `kB`, `MB`, `KiB`, `%d Byte` gibi zaten evrensel birim adları — yani Türkçe açısından pratikte **eksiksiz**.

## Yerelleştirme nasıl çalışıyor?

**gettext mimarisi** (saf standart kütüphane, ek bağımlılık yok):

1. Çevirmenler `humanize.po` dosyasını düzenler (kaynak metin).
2. `msgfmt` bunu ikili `humanize.mo`'ya derler. Kod **sadece `.mo` yükler** — `.po`yu değil.
3. `i18n.py` içindeki `activate(locale, path=None)` → `gettext.translation("humanize", path, [locale])` → `locale/tr_TR/LC_MESSAGES/humanize.mo` aranır.
4. Aktif çeviri **thread-local**'dir (`_CURRENT`), yüklenenler `_TRANSLATIONS` sözlüğünde önbelleklenir.
5. Sayı ayraçları çeviriden değil, `i18n.py`'deki sabit tablolardan gelir: `tr_TR` → binlik `"."`, ondalık `","` (bu yüzden `intcomma` çeviri gerektirmeden çalışır).
6. `deactivate()` = `activate(None)`; `"en"` ile başlayan yereller de çevirisizdir.

## Türkçe çıktı almak için ne yapmalısın?

**Yol 1 — PyPI'dan kurulum (en kolay):** `.mo` dosyaları wheel'in içine dahil edildiği için hazır gelir:

```python
import humanize
humanize.i18n.activate("tr_TR")   # iş bitti
# ... kullan ...
humanize.i18n.deactivate()        # istersen geri dön
```

**Yol 2 — Kaynak checkout'tan:** `.mo` dosyaları git'te **yok** (build artifact). Derlemek için gettext araçları gerekir:

```sh
scripts/update-translations.sh          # tüm yereller için (msgfmt ister)
# ya da tek yerel için:
msgfmt -o src/humanize/locale/tr_TR/LC_MESSAGES/humanize.mo \
        src/humanize/locale/tr_TR/LC_MESSAGES/humanize.po
```

⚠️ Bu makinede `msgfmt` kurulu değil; ben kurmadım (bilgisayarınızı değiştirmemem gerekiyor). İsterseniz `gettext` paketini kurun, sonra bu komut çalışır. Alternatif olarak `activate("tr_TR", path="...")` ile kendi derlediğiniz bir klasörü de gösterebilirsiniz.

## Doğrulama: az önce canlı test ettim

`msgfmt` olmadığı için `.po`yu okuyup saf Python ile `.mo`yu derleyip `/tmp` altından yükledim — **hepsi doğru**:

| Çağrı | tr_TR çıktısı |
|---|---|
| `naturaltime(timedelta(seconds=3600))` | `bir saat önce` |
| `naturaltime(timedelta(seconds=3))` | `3 saniye önce` |
| `naturaldelta(timedelta(days=160))` | `5 ay` (çoğul kuralı da çalışıyor) |
| `naturalday(dün)` | `dün` |
| `precisedelta(2 gün 1 saat 33 sn)` | `2 gün, 1 saat ve 33 saniye` |
| `intcomma(1_234_567.89)` | `1.234.567,89` |
| `intword(1_200_000)` | `1,2 milyon` |
| `ordinal(4)` | `4.` (İngilizce'de `4th`; bağlam duyarlı `msgctxt` çevirisi) |
| `apnumber(4)` | `dört` |
| `naturalsize(1_000_000)` | `1.0 MB` (birim adları bilinçli olarak çevrilmedi) |

`deactivate()` sonrası çıktı `an hour ago`'ya döndü — geçiş temiz çalışıyor.

## Bilmekte fayda var

- **`natural_list` tek istisna**: `"a, b and c"` içindeki "and" sabit kodlanmış, i18n kullanmıyor — Türkçede `ve` çıkmaz (isterseniz küçük bir katkı PR'ı konusu olur).
- **Thread-local**: çok thread'li kodda her iş parçacığının kendi `activate()` çağrısını yapması gerekir.
- Yeni dizgi eklendiğinde çevirileri güncellemek için `scripts/update-translations.sh` akışı var (README'de anlatılıyor).