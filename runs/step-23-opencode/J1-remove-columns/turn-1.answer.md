JDK 25 mevcut ancak Maven toolchains dosyasında tanımlı değil. Derlemeyi doğrulamak için ekliyorum.

gettext kaynak üretimi bu makinede eksik (yalnızca `Messages_en` üretilmiş), antrun adımı da bu yüzden takılıyor. Geçici bir çözümle derlemeyi doğrulayayım (repo değişikliği değil, yalnızca `target` içi):

Buldum: bu runner'da `CI=true` ortam değişkeni, pom'daki `ci-javafx-provided` profilini tetikleyip JavaFX'i `provided` scope'a çekiyor; transitive olarak geçmediği için `javafx.base` module path'e girmiyor. CI değişkenini kapatarak (profil devre dışı) merge zincirini derleyeyim:

Tamamlandı. Birleştirme (Merge) aracının dosya tablosundan **Size** (`LongColumn.SIZE`) ve **Modified/Last modified** (`LongColumn.LAST_MODIFIED`) sütunlarını kaldırdım; artık tabloda Loading, Name, Pages, page ranges ve Selected pages sütunları var (`MergeSelectionPane.java:49-53`).

Doğrulama: `mvn compile` ile pdfsam-merge zinciri sorunsuz derlendi. Not: ortamda iki hazır sorun vardı, değişikliğimle ilgisi yok — (1) `msgcat` (gettext) eksik olduğu için i18n kaynak üretimi tamamlanamıyordu, (2) GitHub Actions'ın otomatik `CI=true` değişkeni `ci-javafx-provided` profilini tetikleyip JavaFX bağımlılıklarını `provided` yapıyor. Doğrulamayı `CI` değişkenini kapatıp i18n için boş bir geçici dosya ile yaptım; repoda buna dair bir değişiklik yapmadım.