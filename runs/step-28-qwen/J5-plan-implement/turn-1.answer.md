Planı hazırlamadan önce Rotate aracının dosya tablosu kodunu inceleyeceğim.

Sütun doğrudan rotate modülünde değil; paylaşılan seçim tablosu bileşeninde olmalı. İlgili dosyaları inceleyeyim.

Kilit nokta bulundu: `RotateSelectionPane` içinde `LongColumn.LAST_MODIFIED` kullanılıyor. Bu sütunun tanımını ve diğer araçlarda kullanımını inceleyeyim.

Temel değişiklik netleşti. Şimdi `MultipleSelectionPane`/`SelectionTable`'ın sütunları nasıl yönettiğine ve rotate testlerine bakayım.

Testler sütuna doğrudan başvurmuyor. Şimdi `MultipleSelectionPane`'in sütunları nasıl aldığına ve tabloda sütuna bağlı başka davranış (sıralama, genişlik) olup olmadığına bakayım.

`SelectionTable` sütunları varargs olarak alıyor. Workspace kaydetme/geri yükleme ve CSS tarafında sütuna bağlı bir şey var mı diye kontrol edeyim.

Workspace kaydı sütun durumu içermiyor, CSS'te de referans yok. Son olarak `RotateToolPanel` kullanımını ve changelog/dokümanda ilgili bir kayıt olup olmadığını kontrol edeyim.

İnceleme tamam; tablo yapısı netleşti. Plan hazır.

**Bulgular:**
- "Last modified" sütunu paylaşılan bileşende: `LongColumn.LAST_MODIFIED` (`pdfsam-ui-components/.../selection/multiple/LongColumn.java`), başlığı i18n ile "Modified".
- Rotate aracı bu sütunu `RotateSelectionPane` kurucusunda `MultipleSelectionPane`'e varargs olarak geçiriyor (`pdfsam-tools/pdfsam-rotate/.../RotateSelectionPane.java:48-54`).
- `SelectionTable` sütunları sadece kurucudaki listeden ekliyor; workspace kayıt/geri yükleme sütun durumu saklamıyor, CSS'te referans yok, rotate testleri sütuna bağlı değil.
- `LAST_MODIFIED` enum'ı merge/extract/alternatemix araçlarında da kullanıldığı için paylaşılan kod ve i18n'de değişiklik gerekmiyor — sadece rotate'in kendi panelinden çıkarılacak.
- Not: Bu makinede Maven derlemesi çalıştırılamıyor (parent POM `com.soberlemur:soberlemur-parent:1.0.26` lokal repoda yok, indirme yasak); doğrulama statik yapılıp derlemeyi sizin tarafınızda çalıştırmak gerekecek.

Plan onaylandı. Plan dosyasını okuyup uygulayayım.

Planı uyguluyorum. Önce `RotateSelectionPane` kurucusundan `LongColumn.LAST_MODIFIED`'ı kaldırıyorum.

Şimdi önerilen testi ekliyorum: `assertFalse` import'u ve "Modified" sütununun olmadığını doğrulayan test.

Statik doğrulama yapıyorum: rotate modülünde `LAST_MODIFIED` referansı kalmadığını ve dosyaların son durumunu kontrol ediyorum.

Tamamlandı. Rotate aracının dosya tablosundan "Last modified" ("Modified") sütunu kaldırıldı.

**Değişiklikler:**
1. `pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java` — kurucudaki sütun listesinden `LongColumn.LAST_MODIFIED` çıkarıldı; tablo artık Loading, Name, Size, Pages ve Page ranges sütunlarıyla bitiyor.
2. `pdfsam-tools\pdfsam-rotate\src\test\java\org\pdfsam\tools\rotate\RotateSelectionPaneTest.java` — kaldırmanın geri dönmemesi için `tableHasNoLastModifiedColumn` testi eklendi (tabloda "Modified" başlıklı sütun olmadığını doğruluyor).

**Bilinçli olarak değişmedi:** `LongColumn.LAST_MODIFIED` enum tanımı ve i18n kaynakları — Merge, Extract ve Alternate Mix araçları bu sütunu hâlâ kullanıyor; onlarda bir değişiklik yok. `LongColumn` import'u rotate tarafında `SIZE` nedeniyle duruyor.

**Doğrulama:**
- Statik kontrol: rotate modülünde `LAST_MODIFIED` referansı kalmadığı grep ile teyit edildi; kurucu `MultipleSelectionPane(String, boolean, boolean, TableColumnProvider...)` imzasıyla uyumlu.
- Bu makinede Maven derlemesi çalıştırılamadı: parent POM `com.soberlemur:soberlemur-parent:1.0.26` lokal repoda yok ve indirme bu bilgisayarda yasak; bu yüzden derleme/test burada doğrulanamadı. Sizin tarafınızda çalıştırın:
  ```
  mvn -pl pdfsam-tools/pdfsam-rotate -am test
  ```
- Manuel kontrol: uygulamayı açıp Rotate aracında dosya ekleyerek Modified sütununun kalktığını, örneğin Merge aracında ise durduğunu görebilirsiniz.