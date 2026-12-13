Türkçe desteğini kaynak koddan doğrulayayım — `i18n.py` modülüne ve Türkçe çeviri dosyasına bakıyorum.

Türkçe dosyası var (458 satır). Çevrilen ifadelerden örnekler göreyim.

Zaman birimi çevirilerine bakıyorum (ngettext çiftleri farklı biçimde):

`naturaltime` için kritik bir detayı (zaman kipi "ago"nun çevirisi) doğrulayayım:

Son bölümü okuyayım — `%s ago` çevirisi ve dosyanın kalanı:

# Türkçe çıktı ve yerelleştirme

## Evet, Türkçe çevirisi var

`src/humanize/locale/tr_TR/LC_MESSAGES/humanize.po` (458 satır) — 2017'de Emre Çintay, 2023'te Furkan Kalkan tarafından çevrilmiş. Kapsam:

| Kategori | Örnekler |
|---|---|
| Zaman birimleri | `%d second` → `%d saniye`, `%d minute` → `%d dakika`, `%d hour` → `%d saat`, `%d day` → `%d gün`, `%d month` → `%d ay`, `%d year` → `%d yıl` (+ ms/µs) |
| Zaman kipleri | `%s ago` → `%s önce`, `%s from now` → `%s sonra` |
| Tarih ifadeleri | `today` → `bugün`, `yesterday` → `dün`, `tomorrow` → `yarın`, `now` → `şimdi` |
| Fuzzy ifadeler | `a moment` → `bir saniye`, `a minute` → `bir dakika`, `an hour` → `bir saat` |
| Sayı ölçekleri | `thousand` → `bin`, `million` → `milyon`, `billion` → `milyar`, `trillion` → `trilyon`, `quadrillion` → `katrilyon`… |
| Liste bağlacı | `%s and %s` → `%s ve %s` |

İki detay: dosya boyutu birimleri (`kB`, `MB`, `KiB`…) bilinçli olarak boş bırakılmış — Türkçe'de de aynı kısaltmalar kullanıldığı için mantıklı. `a moment` için çevirmen `"biraz"` yerine `"bir saniye"` seçmiş ve po dosyasında gerekçesini not düşmüş.

## Yerelleştirme nasıl çalışıyor

`i18n.py` Python'un stdlib `gettext` modülünü kullanır:

1. **Aktivasyon:** `activate("tr_TR")` → `gettext.translation("humanize", <locale klasörü>, ["tr_TR"])` ile çeviri yüklenir ve `_TRANSLATIONS` sözlüğünde önbelleklenir.
2. **Thread-local:** `_CURRENT = local()` — locale **çağıran thread'e özel**dir; farklı thread'ler farklı dillerde çalışabilir.
3. **Arama yolu:** `path` verilmezse paketin içindeki `locale/` klasörü kullanılır (`importlib.resources` ile bulunur). Kendi çevirilerinizi kullanmak için `activate("xx_XX", path="benim/cevirilerim/")` diyebilirsiniz.
4. **Kenar durumlar:** `activate(None)` veya `en` ile başlayan her locale çeviriyi kapatır (İngilizce); bilinmeyen locale → `FileNotFoundError`.
5. **Sayı ayraçları gettext DIŞINDADIR:** `intcomma`/`intword` için binlik ve ondalık ayraçlar `i18n.py` içindeki hardcoded sözlüklerden gelir — `tr_TR` için binlik `"."`, ondalık `","`.

## Kullanımı

`activate` hem `humanize.i18n.activate` hem `humanize.activate` olarak erişilebilir:

```pycon
>>> import humanize
>>> import datetime as dt
>>> humanize.activate("tr_TR")
>>> humanize.naturaltime(dt.timedelta(seconds=3600))
'bir saat önce'
>>> humanize.naturaldelta(dt.timedelta(days=2))
'2 gün'
>>> humanize.intcomma(1_234_567.89)
'1.234.567,89'
>>> humanize.intword(1_200_000)
'1,2 milyon'
>>> humanize.naturalday(dt.date.today())
'bugün'
>>> humanize.deactivate()   # varsayılan (İngilizce) dile döner
```

## Dikkat edilecek iki nokta

1. **Çalışma zamanında `.mo` dosyası gerekir.** Repoda yalnızca `.po` kaynakları var; `.mo` derlemeleri build sırasında üretiliyor (`pyproject.toml` → `build.artifacts = ["*.mo"]`). PyPI'dan `pip install humanize` yaparsanız wheel içinde `.mo` hazır gelir. Bu repodan denemek isterseniz `pip install .` (veya `-e .`) ile kurmanız gerekir — hiçbir şey kurmadan import ederseniz çeviri bulunamaz.
2. **Bu makinede kütüphane kurulu değil** — sistem Python'unda `import humanize` denemesi `ModuleNotFoundError` verdi (bunu doğrulamak için çalıştırdım). Yani önce kurulum gerekiyor; sistem locale'iniz ne olursa olsun humanize yalnızca açık `activate("tr_TR")` çağrısıyla Türkçeye geçer, ortam değişkenlerine bakmaz.

İsterseniz bir sonraki adımda kütüphaneyi bu repodan bir sanal ortama kurup Türkçe çıktıyı gerçekten çalıştırarak doğrulayabilirim.