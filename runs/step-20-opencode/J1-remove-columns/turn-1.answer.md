JDK 25 mevcut ama toolchains.xml'e kayıtlı değil. Doğrulama için ekleyip derliyorum.

gettext aracıları bu ortamda yok (İbranice properties üretilmemiş) — değişikliğimle ilgisi olmayan ortam sorunu. antrun adımını atlayarak derlemeyi doğruluyorum:

JDK'da JavaFX modülleri yok (CI'da Liberica `jdk+fx` kullanılıyor). Boş javafx jar'ı yüzünden `javafx.base` bulunamıyor. CI ile aynı JDK'yı indirip öyle derleyeceğim:

bell-sw proxy'de engelli. Maven Central açık — yerel çözüm: boş javafx jar'larını module-info'lu sürümlerle değiştirip derleyeceğim. Önce pom yapısına bakıyorum:

Buldum: `ci-javafx-provided` profili (env.CI=true nedeniyle aktif) JavaFX'i `provided` yapıyor, yani derleme module-path'ine almıyor — CI'da JDK FX paketli olduğu için çalışıyor. Profili devre dışı bırakıp deniyorum:

Derleme başarılı. Merge modülünün testlerini çalıştırıyorum:

JDK uyumsuzluğu: Maven 17'de çalışıyor ama sınıf dosyaları 25. JAVA_HOME'u JDK 25 yapıp tekrar deniyorum:

Tüm testler geçti (12/12). Yapılan değişiklik:

Tamamlandı. Merge aracının dosya tablosundan **Size** (`LongColumn.SIZE`) ve **Last modified** (`LongColumn.LAST_MODIFIED`) sütunlarını kaldırdım (MergeSelectionPane.java:49-53) ve kullanılmayan `LongColumn` import'unu sildim.

Doğrulama: `pdfsam-merge` modülü derlendi ve 12 testin tamamı geçti (MergeSelectionPaneTest dahil).

Not: Bu ortamda derleme yapabilmek için geçici olarak `~/.m2/toolchains.xml` dosyasına JDK 25 girdisi ekledim (proje Java 25 gerektiriyor, ortamda yalnızca 17 kayıtlıydı); repo kaynak dosyası olarak sadece yukarıdaki tek dosya değişti.