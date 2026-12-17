Şimdi rotate modülünün testlerini çalıştırıyorum:

JDK 25 toolchain isteniyor ama ortamda yok. Mevcut JDK'yı kontrol ediyorum:

`~/.m2/toolchains.xml` yalnızca JDK 17 tanımlıyor; proje JDK 25 istiyor. O dosyayı değiştirmek yerine geçici bir toolchain dosyasıyla Maven'i `-t` seçeneğiyle çalıştıracağım:

Toolchain sorunu çözüldü; şimdi `pdfsam-i18n` modülünde gettext adımı patlıyor. Ortamda gettext araçları eksik olabilir, kontrol ediyorum:

gettext araçları (`msgfmt` vb.) bu makinede yok ve kurulum yapamam. Bağımlılık zincirini ve alternatif doğrulama yolunu inceliyorum:

`I18nContext.tr()` kaynak paketi yoksa zarif şekilde geri düşüyor (özdeş metin döndürüyor). i18n testlerinin ve gettext mojolarının "skip" desteğini kontrol ediyorum:

i18n testleri gerçek çeviri içeriğine bağlı değil. ui-components testlerinin çeviriye dayalı iddiası var mı ve mojoların CLI parametre adları ne, kontrol ediyorum:

Mojoda CLI override yok. DistMojo'nun `isNewer/touch` metotları var — çıktılar po kaynaklarından yeniyse üretimi atlayabilir. Bytecode'a bakıyorum:

Build gerçekte antrun'da patlıyor (msgcat/msgfmt yok → `Messages_iw.properties` üretilmiyor). DistMojo po'dan yeni olan çıktıyı atlıyor ve default paketleri zaten boş `touch` ile üretiyor. Yani: tüm `Messages_*.properties` dosyalarını po'lardan üretip zaman damgalarını po'lardan taze yaparsam gettext adımı hiç native araç çağırmadan geçer. Fabrikanın çıktı adlandırmasını doğruluyorum:

`msgcat --no-location -p -o <out> <po>` çağrılıyor; dosya adı po adından `GettextUtils.getJavaLocale` ile türetiliyor. Bu dönüşümü ve po dosyalarındaki çoğul yapıları kontrol ediyorum:

`he.po` var ama `iw.po` yok — antrun'un `Messages_iw`→`he` yeniden adlandırması, `getJavaLocale("he")`'in `iw` döndürdüğünü gösteriyor. Tam dönüşümü okuyorum:

`he→iw`, `yi→ji`, `id→in` eşlemesi var; `antrun` de `iw→he` düzeltiyor. Şimdi po'ları properties'e çeviren yardımcı betiği yazıyorum (yardımcı dosya, sonda sileceğim):

i18n modülü bu kez geçti ("Locale set to en" — properties çalıştı). Şimdi `pdfsam-themes` JPMS derlemesinde `javafx.base` bulunamıyor. İnceliyorum:

İki bulgu: (1) `he.po`'nun hedefi antrun tarafından her derlemede `Messages_he` olarak taşındığı için her mvn öncesi properties'leri yeniden üretmem gerekecek; (2) asıl hata: `javafx-base` **provided** scope'ta — `ci-javafx-provided` profili bu makinede aktif, o yüzden themes'e geçişli gelmiyor. Profilin aktivasyonuna bakıyorum:

Profil `env.CI=true` ile aktifleşiyor (GitHub Actions ortamı). Gerçek CI'nin nasıl derlediğine bakıyorum:

Kök neden netleşti: `pdfsam-i18n`'in `module-info`su `requires transitive javafx.base` diyor; `CI=true` bu ortamda `ci-javafx-provided` profilini tetikleyip javafx'i provided yapıyor, bu yüzden themes'e geçmiyor. Tek komutluk çalıştırmada `CI` değişkenini kaldırıp (kalıcı ortam değişikliği yok) properties'leri de yeniden üretip deniyorum:

Derleme tamamen geçti; şimdi sadece TestFX'in Monocle headless platformu eksik. CI bunu `xvfb-run` ile çalıştırıyor. Monocle artefaktı ve xvfb-run var mı bakıyorum:

`-am` zincirinde ui-components'in TestFX testleri Monocle sorunundan patlıyor (ortam sorunu; benim değişikliğim rotate modülünde). Önce CI'ye benzer şekilde Monocle'suz, Xvfb altında tam denemeyi yapıyorum:

Benim hatam: `LongColumn.SIZE` hâlâ kullanılıyor, import'u yanlış kaldırmışım. Geri ekliyorum:

Tüm testler geçti. Yardımcı dosyaları temizleyip son durumu doğruluyorum:

Plan uygulandı. Yapılan tek değişiklik (`RotateSelectionPane.java:49-50`): `LongColumn.LAST_MODIFIED` sütunu tablodan kaldırıldı. `LongColumn` import'u kaldı çünkü `LongColumn.SIZE` hâlâ kullanılıyor (ilk denemede import'u da silmiştim, derleme hatasından sonra geri ekledim).

**Doğrulama** – `mvn -pl pdfsam-tools/pdfsam-rotate -am test` zinciri yeşil: rotate 13 test (RotateSelectionPaneTest dahil) ve tüm bağımlı modüller (i18n 8, model 82, core 111, persistence 48, ui-components 312) hatasız geçti.

**Ortam notları** (kurulum yapmadan aştıklarım):
- Proje JDK 25 toolchain istiyordu; `~/.m2/toolchains.xml`'e dokunmadan geçici bir toolchain dosyasıyla Maven'i çalıştırdım.
- gettext araçları (`msgcat`/`msgfmt`) makinede yoktu; `pdfsam-i18n` derlemesi için po dosyalarından `Messages_*.properties`'leri geçici bir betikle üretip gettext adımının atlamasını sağladım.
- Bu makinede `CI=true` olduğu için `ci-javafx-provided` profili javafx'i provided yapıp `pdfsam-themes` derlemesini kırıyordu; tek komutluk çalıştırmada `CI` değişkenini kaldırarak çözdüm.
- TestFX testlerini CI'daki gibi `xvfb-run` altında çalıştırdım.

Geçici yardımcı dosyaların tümü silindi; projede yalnızca istenen değişiklik kaldı.