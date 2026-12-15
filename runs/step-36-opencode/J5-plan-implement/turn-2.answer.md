`LongColumn.SIZE` hâlâ kullanıldığı için import'u geri eklemem gerekiyor:

Şimdi testleri çalıştırıyorum:

JDK 25 toolchain istiyor, makinede JDK 17 var. Makinede başka JDK var mı bakayım:

JDK 25 makinede mevcut. `~/.m2`'ye dokunmadan, geçici bir toolchains dosyasıyla Maven'i `-t` bayrağıyla çalıştıracağım:

Build `pdfsam-i18n` modülünde durdu (benim değişikliğimle ilgisi yok). İlgili pom'u inceleyeyim:

Sadece `Messages.properties` ve `Messages_en.properties` üretilmiş — diğer dillerin dönüştürülmesi sessizce başarısız olmuş. Nedenini görmek için gettext adımının çıktısına bakayım:

Kök neden bulundu: gettext eklentisi .po dosyalarını dönüştürmek için yerel `msgcat` (GNU gettext) aracına ihtiyaç duyuyor, makinede kurulu değil; bu yüzden `Messages_iw.properties` üretilmiyor ve antrun adımı patlıyor. Bu benim değişikliğimden bağımsız bir ortam eksikliği — kurulum yapamam, ama başka yollarla doğrulamayı deneyebilirim:

Yerel repoda pdfsam artifact'ları yok, o yüzden `-am` olmadan derlenemiyor. Antrun adımını geçici olarak atlayarak ilerlemeyi deneyeyim — plugin'in `skip` property'sini yerel repodaki plugin tanımından doğrulayayım:

`-Dmaven.antrun.skip=true` geçerli. Şimdi rotate modülünü test edelim:

PowerShell `-D` argümanını bölüyor; tırnak içine alıp tekrar çalıştırıyorum:

`pdfsam-themes` derlemesi `javafx.base` modülünü bulamıyor. JavaFX'in bu projede nasıl yapılandırıldığına bakayım:

CI'nin resmi build'i iki şey kullanıyor: JavaFX gömülü JDK (`jdk+fx`, Liberica Full) ve `gettext`. Bu makinede Temurin JDK 25'in JavaFX'siz sürümü var ve `env.CI=true` olduğu için JavaFX'i `provided` sayan profil aktif — bu yüzden `javafx.base` bulunamıyor. Pom'da `javafx.platform` tanımı var mı bakayım:

`pdfsam-themes` gerçek bir `module-info.java`'ya sahip ve `javafx.base` gerektiriyor. Debug ile derleme komutundaki module-path'i inceleyeyim:

Sorun netleşti: CI profilinde JavaFX `provided` olunca module-path'e girmiyor; CI'da bu, JavaFX gömülü JDK ile çalışıyor. Bu makinedeki Temurin'de JavaFX yok. Profil kapatarak Maven jar'larından kullanmayı deneyeceğim — önce jar'ların module-info yapısına bakayım:

Ana jar boş, gerçek modül `-win` jar'ında. CI profilini kapatarak (JavaFX compile scope'a döner) testleri çalıştırıyorum:

Tüm testler geçti. Geçici dosyaları temizleyip değişiklik durumunu kontrol edeyim:

Plan uygulandı ve doğrulandı:

**Değişiklik** — `pdfsam-tools\pdfsam-rotate\...\RotateSelectionPane.java` tek dosyada (1 ekleme, 2 silme):
- `LongColumn.LAST_MODIFIED` sütunu tablo kurucusundan çıkarıldı (RotateSelectionPane.java:51)
- `LongColumn` import'u kaldı çünkü `LongColumn.SIZE` hâlâ kullanılıyor

**Doğrulama** — `mvn -pl pdfsam-tools/pdfsam-rotate -am test`: BUILD SUCCESS, 13/13 test geçti (RotateSelectionPaneTest dahil).

**Ortam notları** (değişiklik yapmadan geçici çözümlerle aştım, bilginize):
- Makinede JDK 25 (Temurin, JavaFX'siz) var; pom `ci-javafx-provided` profilini (`env.CI=true`) zorunlu kılınca `javafx.base` bulunamadı → `-P!ci-javafx-provided` ile profil kapatıldı
- `msgcat` (GNU gettext) kurulu olmadığı için `pdfsam-i18n` içindeki antrun adımı düşüyor → `-Dmaven.antrun.skip=true` ile atlandı (yalnızca İbranice kaynak dosyası adlandırmayı etkiler, testleri etkilemez). Kalıcı build için resmi CI'daki gibi `gettext` kurulumu ve JavaFX gömülü (`jdk+fx`) bir JDK gerekir