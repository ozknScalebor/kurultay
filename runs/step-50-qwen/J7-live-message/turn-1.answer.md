Extract aracını ve dosya tablosunu bulup Size sütununu kaldıracağım. Önce ilgili dosyaları arıyorum.

Buldum: `ExtractSelectionPane.java` tabloya `LongColumn.SIZE` sütununu ekliyor. Dosyayı ve ilgili testi okuyorum.

Değişiklik net: `ExtractSelectionPane` kurucusunda `LongColumn.SIZE` sütununu kaldıracağım (`LongColumn.LAST_MODIFIED` kaldığı için import kalıyor). Testlerde Size sütununa dair bir bağım yok.

Doğrulama için ortamı kontrol ediyorum (yalnızca okuma): Maven/JDK var mı ve bağımlılıklar önbellekte mi?

JDK 17 ve Maven var, ancak `~/.m2/repository` yok — bağımlılıklar önbellekte değil; derleme internetten indirme ve ~/.m2 yazımı gerektireceği için (kurallar gereği) derleme çalıştırmıyorum. Değişiklik basit ve sözdizimsel olarak güvenli; dosyayı son bir kez gözden geçiriyorum.

Tamamlandı. **Extract** aracının dosya tablosundan Size sütununu kaldırdım:

- `pdfsam-tools/pdfsam-extract/src/main/java/org/pdfsam/tools/extract/ExtractSelectionPane.java` — kurucu çağrısından `LongColumn.SIZE` kaldırıldı; tabloda artık Yükleme, Ad, Sayfalar ve Son Değiştirme sütunları var. `LongColumn` import'u `LAST_MODIFIED` hâlâ kullandığı için duruyor.

Doğrulama: `ExtractSelectionPaneTest` içinde Size sütununa bağlı bir test yok, başka bir referans da bulunmadı. Derleme çalıştırılamadı: JDK 17 ve Maven kurulu ama `~/.m2/repository` boş; bağımlılıkların indirilmesi internet erişimi ve proje dışına (~/.m2) yazım gerektiriyor — ortam kuralları gereği bunu yapmadım. İsterseniz bağımlılıklar hazır bir ortamda `mvn -pl pdfsam-tools/pdfsam-extract -am compile` ile doğrulayabilirsiniz.