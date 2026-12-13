Değişiklik uygulandı. Şimdi doğrulama için Maven testini çalıştırıyorum:

PowerShell `-D` argümanlarını ayrıştırdı; tırnaklayıp tekrar çalıştırıyorum:

Build, ortamda `msgcat` (gettext) olmaması nedeniyle i18n modülünde kesiliyor – benim değişikliğiyle ilgisi yok. Rotate modülünü yerel depodaki hazır artifact'larla derlemeyi deniyorum:

Şu anki hata `javafx.base` modülünün bulunamaması – bu da ortamla ilgili. Parent pom'da JavaFX nasıl tanımlanmış bakıyorum:

Nedeni bulundu: CI profile'ı (`CI=true` ortam değişkeni) JavaFX'i `provided` yapıyor, çünkü projenin gerçek CI'sı JavaFX yüklü bir JDK kullanıyor (`jdk+fx`). Bu ortamdaki Temurin JDK'da FX yok. Profile'ı devre dışı bırakıp JavaFX'i Maven'dan çözdürüyorum:

Plan uygulandı, build başarılı.

**Yapılan değişiklik:** `RotateSelectionPane.java:49-51` – `super(...)` çağrısından `LongColumn.LAST_MODIFIED` çıkarıldı (ortak `LongColumn` enum'una dokunulmadı, diğer araçlar etkilenmedi).

**Doğrulama:** `mvn -pl pdfsam-tools/pdfsam-rotate -am test` → **BUILD SUCCESS**, 9 modülün tamamı derlendi, `RotateSelectionPaneTest` dahil tüm testler geçti. Not: Bu ortamda build'i çalıştırabilmek için iki ortam-spesifik flag gerekti (değişikliğin kendisiyle ilgisi yok): gettext'in eksik olması nedeniyle `-Dmaven.antrun.skip=true` ve bu JDK'da JavaFX bulunmadığı için `-P '!ci-javafx-provided'`.