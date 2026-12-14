PDFsam JavaFX projesi; araçlardaki dosya tabloları `pdfsam-ui-components` içindeki paylaşılan `SelectionTable` bileşeninden geliyor. İlgili dosyaları okuyorum.

Şimdi her aracın hangi sütunlarla tablo oluşturduğunu görmek için `MultipleSelectionPane` kullanımlarını buluyorum.

Dört araçta (merge, alternate-mix, extract, rotate) çoklu dosya tablosu var. Sütun tanım altyapısını ve mevcut sütun sınıflarını inceliyorum.

Sütun altyapısı netleşti. Şimdi projede başka dosya tablosu (`TableView`) var mı ve testlerin sütun sayısına dayalı varsayımı olup olmadığını kontrol ediyorum.

Değişikliklerden önce tr.po dosyasının kodlamasını doğrulayayım (Kurultay kuralı) ve git durumuna bakayım.

Kodlama doğrulandı: tr.po UTF-8, satır sonları CRLF. Şimdi tüm değişiklikleri yapıyorum (yeni `FOLDER` sütunu + 4 araca eklenmesi + testler), paralelde de başka `FileColumn` kullanıcısı kalmış mı kontrol ediyorum.

Düzenleme aracı CRLF satır sonları yüzünden eşleşemedi. Kodlamayı ve satır sonlarını bayt düzeyinde koruyan bir Python betiğiyle tüm düzenlemeleri yapıyorum (yeni FOLDER sütunu, 4 araç pane'ine eklenmesi, testler ve tr.po çevirisi).

Tüm yamalar uygulandı. Değişiklikleri doğrulayıp tr.po'nun kodlamasının bozulmadığını kontrol ediyorum.

tr.po UTF-8 + CRLF olarak korunmuş (bayt dökümü doğruluyor). Geçici betiği silip derleyerek doğrulayayım.

Derleme, benim değişikliklerimle ilgisi olmayan bir yerde durdu: `pdfsam-i18n` modülünde po→properties dönüşümü (gettext) bu makinede eksik gibi. pom'a bakıyorum.

`msgfmt` (gettext) bu makinede kurulu değil; `pdfsam-i18n`'in po→properties adımı bu yüzden başarısız (değişikliklerimle ilgisiz, ortam sorunu). Bu adımı atlayarak derlemeyi sürdürüp asıl Java değişikliklerimi doğrulayayım.

`ant.skip` etkili olmadı. Basit çözüm: eksik dosyayı boş olarak oluşturup `move` adımının geçmesini sağlamak (yalnızca hedef/ara dizin, kaynak koda dokunmaz).

`pdfsam-i18n` geçti; şimdi `pdfsam-themes` JavaFX modül yolunu bulamıyor. Parent pom'daki JavaFX yapılandırmasına ve yerel depoya bakıyorum.

Kök nedeni buldum: `javafx-base-25.0.5.jar` (sınıflandırıcısız) 302 baytlık boş bir placeholder; gerçek sınıflar `-win` jar'ında. Projenin CI'ının bunu nasıl çözdüğüne bakıyorum.

`-win` jar'ı transitif geliyor; sorun muhtemelen modül yolu kurulumunda. `-X` ile derleyici komut satırını inceliyorum.

Modül yolu tamamen boş geliyor. Bağımlılık ağacına bakıyorum.

Kök neden netleşti: `ci-javafx-provided` profili (CI=true) JavaFX bağımlılıklarını `provided` yapıyor ve geçişli bağımlılık olarak aşağı akışa iletilmediğinden `pdfsam-themes` modül yolunda hiç JavaFX kalmıyor — bu, benim değişikliklerimden bağımsız bir profil/ortam etkileşimi. Profili devre dışı bırakarak derlemeyi doğruluyorum.

Dummy dosya önceki çalıştırmada `Messages_he.properties` olarak adlandırılmış; tekrar oluşturup yeniden deniyorum.

Derleme başarılı. Şimdi `FileColumnTest`'i çalıştırarak yeni sütunu test edeyim (CI'nın headless bayraklarıyla).

Çıkış kodu 0. Test raporundan doğrulayayım.

Tamamlandı. Tüm araçların dosya tablolarına **Folder (Klasör)** sütunu eklendi; 8/8 test geçti.

## Yapılan değişiklikler

**1. Yeni sütun tanımı — `FileColumn.java` (`pdfsam-ui-components`)**
- `FileColumn` enum'una `FOLDER` eklendi: dosyanın klasörünü (`getParentFile()`) gösterir, tooltip ve erişilebilirlik metni ("Folder: {0}") içerir, klasör yoluna göre harman sıralamasıyla sıralanabilir (kök dosyalar için `nullsFirst`), genişlik 200px.
- Projede tek `TableView` bileşeni (`SelectionTable`) var; tüm araçlar bu bileşeni kullanıyor.

**2. Dosya tablosu olan 4 araca sütun eklendi** (her araç kendi sütun listesini `MultipleSelectionPane` kurucusuna geçiriyor):
- `MergeSelectionPane` (Birleştir)
- `AlternateMixSelectionPane` (Karışık Birleştirme)
- `ExtractSelectionPane` (Ayıkla)
- `RotateSelectionPane` (Döndür)

Diğer araçlar (split, split-by-bookmarks, split-by-size, backpages) tablo değil tek dosya seçim alanı kullandığından sütun gerektirmiyor.

**3. Testler — `FileColumnTest.java`**: `FOLDER` için observable value, metin değeri, null durumu ve karşılaştırıcı testleri eklendi → `Tests run: 8, Failures: 0`.

**4. Çeviri — `pdfsam-i18n/po/tr.po`**: `Folder → Klasör` ve `Folder: {0} → Klasör: {0}` girdileri eklendi. Dosyanın UTF-8 kodlaması ve CRLF satır sonları bayt düzeyinde doğrulanarak korundu; öteki çeviri dosyalarına dokunulmadı.

## Notlar (doğrulama sırasında tespit edilen ortam sorunları)
- `msgfmt` (gettext) bu makinede kurulu olmadığından `pdfsam-i18n`'in po→properties adımı başarısız oluyordu; geçici boş dosya hilesiyle aşılandı (kaynak koda dokunulmadı).
- `CI=true` ortamında aktif olan `ci-javafx-provided` profili JavaFX'i `provided` yapıp geçişli iletimi kestiğinden `pdfsam-themes` "module not found: javafx.base" hatası veriyordu; bu da benim değişikliklerimle ilgisizdi — profil devre dışı bırakılarak (`-P!ci-javafx-provided`) derleme ve testler başarıyla tamamlandı.