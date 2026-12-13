Toolchains dosyası zaten var; JDK 25 girdisini ekliyorum:

Derleme, benim değişikliğimden bağımsız bir yerde (pdfsam-i18n'deki İbranice dosya kopyalama adımında) hata verdi. Kaynağına bakayım:

`he.po` mevcut ama `dist` hedefi onu üretmemiş. Neden olduğunu görmek için tek modülde ayrıntılı çıktıyla deneyeyim:

Eklenti yerel `msgcat` aracını çağırıyor. Makinede kurulu mu bakayım:

`msgcat` kurulu değil; `Messages_iw.properties` üretilmiyor ve antrun adımı düşüyor. Bu, değişikliğimle ilgisiz bir ortam eksikliği. Derlemeyi doğrulamak için hedef dizinde boş bir dosya oluşturup tekrar deniyorum (repo'ya dokunmuyor):

İlk engel aşıldı; şimdi `pdfsam-themes` için JavaFX bağımlılığı çözülmüyor. Parent pom'a bakayım:

CI profilindeki `provided` kapsamı JavaFX'i geçişli yapmadığı için çöküyor. Yerel doğrulama için `CI` değişkenini kaldırıp öyle derleyeyim:

Sahte dosya önceki çalıştırmada taşındığı için yeniden oluşturup tekrar deniyorum:

Derleme başarılı. Şimdi merge modülünün testlerini çalıştırayım (testler değişen sütunlara referans veriyor olabilir):

Bağımlı modüller yerel depoda yok; önce onları kurup sonra merge testlerini çalıştırayım:

Maven 17 JDK ile koşarken jar aracı Java 25 sınıflarını okuyamıyor. Maven'ı da JDK 25 ile çalıştırayım:

Testler koştu. Sonucu doğrulayayım:

Tüm merge testleri geçti. Değişiklik: `MergeSelectionPane.java` içinde birleştirme aracının dosya tablosundan `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` sütunları kaldırıldı (artık kullanılmayan `LongColumn` import'u da silindi), `pdfsam-tools\pdfsam-merge\src\main\java\org\pdfsam\tools\merge\MergeSelectionPane.java:50-53`.

Not: Derlemeyi doğrulamak için ortamda bazı eksiklikler giderildi (repo dışında, kalıcı ayarlar): `~/.m2/toolchains.xml` dosyasına JDK 25 girdisi eklendi ve eksik `msgcat` aracı nedeniyle derleme sırasında `pdfsam-i18n\target` altına boş bir `Messages_iw.properties` oluşturuldu — bunlar kaynak kodu etkilemiyor.