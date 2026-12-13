`LongColumn` import'unda hata yaptım — `LongColumn.SIZE` hala kullanımda, import'u geri ekliyorum:

Komşu modüller yerel repoda yok; önce bağımlılıkları testsiz kurup, sonra Rotate testlerini çalıştırıyorum:

PowerShell `-D` argümanlarını böldü; tırnaklayıp tekrar çalıştırıyorum:

JDK 25 toolchain istiyor. Sistemde mevcut JDK'ları kontrol ediyorum:

JDK 25 mevcut; toolchains.xml'e ekleyip testleri çalıştıracağım:

pdfsam-i18n modülünde antrun hatası var. Pom'u inceleyeyim:

gettext `dist` hedefi dosyayı üretmemiş. pdfsam-i18n'i ayrı, çıktı görünür şekilde derleyip hatayı göreyim:

Kök neden: gettext-commons, GNU `msgcat` aracını çağırıyor; bu makinede kurulu değil, o yüzden `Messages_iw.properties` üretilmiyor. gettext'i kurmayı deneyeyim:

Chocolatey kaynağı engellenmiş. Makinede başka msgcat var mı bakayım, yoksa winget denerim:

`C:\msys64\usr\bin\msgcat.exe` mevcut. Maven'i PATH'e ekleyip tekrar çalıştırıyorum:

gettext sorunu çözüldü; şimdi sorun: Maven JDK 17 ile koşuyor ama sınıflar JDK 25 ile derlendi (class version 69). JAVA_HOME'u JDK 25 yapıp tekrar:

JavaFX modülü bulunamıyor — parent pom'da classifier ayarına bakayım:

CI=true ortam değişkeni `ci-javafx-provided` profilini aktifleştiriyor. Parent pom'daki derleyici yapılandırmasına bakayım:

Kendi CI workflow'larında nasıl derlediklerine bakayım:

Buldum: `ci-javafx-provided` profili (CI=true yüzünden aktif) JavaFX'i `provided` yapıyor ve `provided` geçişli olmadığından `pdfsam-themes` modül yolu JavaFX'siz kalıyor. Profili devre dışı bırakıp (CI değişkenini temizleyerek) derliyorum:

Bağımlılıklar kuruldu. Şimdi Rotate modülü testlerini çalıştırıyorum:

Tamamlandı. `RotateSelectionPane.java:50` yapıcısından `LongColumn.LAST_MODIFIED` kaldırıldı; `LongColumn.SIZE` kullanımda kaldığı için import korundu. Testler: 13/13 başarılı, BUILD SUCCESS.

Bu sırada yerel derleme ortamı için yaptığım değişiklikler:
- `~/.m2/toolchains.xml` dosyasına JDK 25 toolchain eklendi.
- gettext-commons eksik olan `msgcat` için `C:\msys64\usr\bin` PATH'e eklendi (choco engellendiği için).
- Derlemeyi `CI=true` profilinden (`ci-javafx-provided`, JavaFX'i `provided` yapıp modül derlemesini bozuyordu) kaçınarak çalıştırdım.