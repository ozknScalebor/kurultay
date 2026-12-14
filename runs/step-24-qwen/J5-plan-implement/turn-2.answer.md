Planı uyguluyorum: kolonu kaldırıp derleme/doğrulama için build kurulumunu hazırlıyorum.

Düzenleme tamam. Şimdi doğrulama için ortamı kontrol ediyorum: Maven/JDK konumu ve upstream modüllerin local repoda kurulu olup olmadığı.

Maven ve JDK 25 hazır; upstream modüller (`pdfsam-ui-components` dahil) local repoda kurulu. POM'da toolchains zorunluluğu var mı diye hızlıca bakıp testi çalıştırıyorum.

Toolchains gereksinimi JDK 25 istiyor. Proje-lokal bir toolchains dosyası oluşturup (geçici, sonrasında sileceğim) Maven'ı JDK 25 ile çalıştırarak rotate modülünün testini çalıştırıyorum.

BUILD SUCCESS — 13 testin tamamı geçti. Şimdi geçici toolchains dosyasını sileceğim ve son değişiklik durumunu doğrulayacağım.

Değişiklik tek dosyada, planladığı gibi. Bu çalıştırmada cmd.exe tek tırnağı kaldırmadığı için `-P '!ci-javafx-provided'` bayrağı literal geçti (uyarı: profile yok) — build yine de geçti çünkü JavaFX Maven'dan çözüldü. Bu cmd.exe tuhaflığını proje belleğine not ediyorum:

Plan uygulandı ve doğrulandı.

## Yapılan değişiklik
`pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java` — kurucudaki `super(...)` çağrısından `LongColumn.LAST_MODIFIED` kaldırıldı. Rotate aracının dosya tablosundaki kolonlar artık: Yükleme, Name, Size, Pages, sayfa aralığı girişi. `LongColumn` import'u kaldı (`LongColumn.SIZE` hâlâ kullanımda). Başka hiçbir dosya değişmedi (`git status` temiz, tek dosya).

## Doğrulama
- `mvn -pl pdfsam-tools/pdfsam-rotate test` (Maven JDK 25 üzerinde, proje-lokal toolchains dosyası ile): **BUILD SUCCESS**
- **Tests run: 13, Failures: 0, Errors: 0, Skipped: 0** — `RotateOptionsPaneTest` (4), `RotateParametersBuilderTest` (3), `RotateSelectionPaneTest` (5), `TestCycles` (1)
- Geçici toolchains dosyası (`.qwen\tmp\toolchains-jdk25.xml`) silindi.

## Şeffaflık notu
Bu çalıştırmada `-P '!ci-javafx-provided'` bayrağı cmd.exe tek tırnağı literal geçirdiği için devre dışı bırakma uygulanmadı ("could not be activated because it does not exist" uyarısı); yine de build geçti çünkü JavaFX Maven'dan çözüldü ve söz konusu profil tek modüllük çalıştırmada aktif değildi. Gelecekte cmd.exe'de çift tırnak kullanılmalı: `-P "!ci-javafx-provided"` — bu ayrıntıyı proje belleğine not ettim.

Sonraki adım istersen: değişikliği bir commit'e alabilirim (şu an çalışma dizininde duruyor).