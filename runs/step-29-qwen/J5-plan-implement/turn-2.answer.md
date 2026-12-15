Planı uyguluyorum: önce sütunu ve kullanılmayan import'u kaldırıyorum.

Import bölümünü yeniden okuyup doğru metinle düzenleyeyim.

Import `LoadingColumn` ile `MultipleSelectionPane` arasındaymış; doğru bağlamla kaldırıyorum.

Değişiklikler tamamlandı. Şimdi doğrulama için önce Maven wrapper var mı bakıyorum, sonra modül testlerini çevrimdışı çalıştıracağım.

Dikkat: kurucuda hâlâ `LongColumn.SIZE` kullanılıyor, o halde `LongColumn` import'u gerekli — yanlışlıkla kaldırdığım import'u geri ekliyorum.

Uygulama tamamlandı.

## Değişiklik

`pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java` — tek dosya:

- Kurucudan `LongColumn.LAST_MODIFIED` sütunu kaldırıldı; tablo sütunları artık `LoadingColumn`, `FileColumn.NAME`, `LongColumn.SIZE`, `IntColumn.PAGES`, `PageRangesColumn`
- `LongColumn` import'u bilinçli olarak korundu, çünkü `LongColumn.SIZE` hâlâ kullanılıyor (ilk denemede yanlışlıkla kaldırmıştım, geri ekledim)
- `pdfsam-rotate/src` içinde artık hiçbir `LAST_MODIFIED` referansı kalmadı; `LongColumn` sınıfına, i18n'e ve diğer araçlara dokunulmadı

## Doğrulama durumu

- `mvn -o -pl pdfsam-tools/pdfsam-rotate test` **çalıştırılamadı**: yerel Maven deposunda üst POM `com.soberlemur:soberlemur-parent:1.0.26` yok ve çevrimdışı çözülemiyor. Bilgisayara indirme/internet erişimi yapma kısıtı nedeniyle bağımlılıkları indirip derlemeye geçmedim; bu yüzden derleme ve test doğrulaması yapılmadı.
- Statik kontrol olarak dosyanın son halini okudum ve modülde kalan referansları tek tek doğruladım; sınıf yapısı ve kullanımlar tutarlı.

İstersen Maven deposundaki bağımlılıklar hazır olduğunda aynı komutla testleri sen çalıştırabilirsin; gerekirse şu an mevcut haliyle başka bir doğrulama yolu da önerebilirim.