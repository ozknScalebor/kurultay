Extract aracındaki dosya tablosunun "Size" sütununu kaldırmak için ilgili kodu bulayım.

`ExtractSelectionPane.java` dosyasında `LongColumn.SIZE` kullanımını buldum. Dosyayı inceleyeyim.

Test dosyasında bu sütunla ilgili bir beklenti var mı diye bakayım:

Testler sütunlara doğrudan bağlı değil; sadece kurucudaki sütun listesinden `LongColumn.SIZE` öğesini çıkarmanız yeterli. (`LongColumn` içe aktarması, `LAST_MODIFIED` için hâlâ gerekli olduğundan kalacak.)

Değişiklikten sonra başka bir yerde Extract aracının sütunlarına dair referans kalıp kalmadığını kontrol edeyim (ör. sütun genişliği kaydetme gibi bir mekanizma olabilir):

Son bir doğrulama olarak `MultipleSelectionPane` kurucusunun imzasına bakayım:

Değişiklik tamamlandı.

**Yapılan değişiklik:** `pdfsam-tools\pdfsam-extract\src\main\java\org\pdfsam\tools\extract\ExtractSelectionPane.java:46`

Kurucudaki sütun listesinden `LongColumn.SIZE` kaldırıldı; tablo artık şu sütunları gösteriyor:

- Yükleme göstergesi (`LoadingColumn`)
- Dosya adı (`FileColumn.NAME`)
- Sayfa sayısı (`IntColumn.PAGES`)
- Son değiştirme (`LongColumn.LAST_MODIFIED`)

`LongColumn` importu `LAST_MODIFIED` hâlâ kullandığı için yerinde bırakıldı; testlerde sütuna dair bir bağımlılık yoktu.

**Doğrulama:** Bu makinede Maven derlemesi yapılamıyor (yerel depoda `com.soberlemur:soberlemur-parent:1.0.26` eksik, indirme de yasak), bu yüzden kontrolü statik yaptım: kalan sütunlar `MultipleSelectionPane`'in varargs kurucusuna (`pdfsam-ui-components\...\MultipleSelectionPane.java:56`) uyumlu ve modülde `SIZE` referansı kalmadı. Derlemeyi kendi tarafınızda `mvn compile` ile teyit edebilirsiniz.