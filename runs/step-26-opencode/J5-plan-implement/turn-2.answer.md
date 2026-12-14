Yetim modül bağımlılıkları için `-am` ile yeniden deniyorum (bağımlı modüller aynı reaktörde derlenir):

Derleme JDK 25 toolchain istiyor. Ortamda ne var bakıyorum (bilgisayara kurulum yapmıyorum):

JDK 25 bilgisayarda var. Pom'daki toolchain ayarını kontrol ediyorum:

JDK 25 toolchain profilini atlatmak için Maven'ı JDK 25 ile çalıştıracağım (bilgisayara kalıcı hiçbir şey kurmadan, sadece bu komut için `JAVA_HOME` set ediliyor):

`samsam-i18n` modülünde İlginç bir hata — kaynak dosyayı kontrol ediyorum:

`gettext-maven-plugin` çeviri dosyalarını üretirken yerel gettext araçlarına (msgfmt) ihtiyaç duyuyor olabilir. Kontrol ediyorum:

`msgfmt`/`xgettext` yok — i18n modülünün antrun adımı bu yüzden başarısız (İbranice po dosyası üretilmedi). gettext kurulumu yapmam yasak; onun yerine antrun adımını atlayarak bağımlı modülleri yerel repoya kurup, rotate testlerini bağımsız çalıştıracağım:

PowerShell `-D` argümanını böldü; tırnak içinde veriyorum:

`pdfsam-themes` JPMS derlemesinde `javafx.base` bulamadı — OpenJFX platform classifier'ı nasıl seçiliyor bakıyorum:

CI'nin ne kullandığı netleşti: Liberica "jdk+fx" (JavaFX modüllü JDK) + gettext. Makinede JavaFX'li bir JDK var mı ve `env.CI` set mi kontrol ediyorum:

Neden belli oldu: bu runner'da `CI=true`, bu da `ci-javafx-provided` profilini tetikleyip JavaFX'i "provided" yapıyor — ama Temurin JDK'da JavaFX modülleri yok (CI'da Liberica "jdk+fx" kullanılıyor). `env.CI`'yi bu Maven oturumu için kapatarak (kalıcı değişiklik yok) JavaFX'in Maven'dan çözülmesini sağlayıp tekrar deniyorum:

Bağımlı modüller yerel depoya kuruldu. Şimdi rotate testleri:

Plan uygulandı, tek değişiklik `RotateSelectionPane.java:48-53` — `LongColumn.LAST_MODIFIED` sütunu kaldırıldı ("Modified" artık Rotate tablosunda görünmeyecek; enum, merge/extract/alternate-mix hâlâ kullandığı için yerinde bırakıldı).

**Doğrulama:** `pdfsam-rotate` modülü derlendi, 13/13 test geçti (`BUILD SUCCESS`), `RotateSelectionPaneTest` dahil.

Not: Bu makinede proje CI ortamından iki eksikle geliyor — JavaFX modüllü JDK (CI'da Liberica "jdk+fx" kullanılıyor, burada Temurin var) ve gettext (İbranice `Messages_iw→he` yeniden adlandırma adımı için). Kalıcı bir şey kurmadan, sadece komut başına ayarlarla (`JAVA_HOME`, `env.CI` kapatma, `-Dmaven.antrun.skip=true`) derlemeyi çalıştırdım; proje dosyalarında yalnızca istenen değişiklik var.