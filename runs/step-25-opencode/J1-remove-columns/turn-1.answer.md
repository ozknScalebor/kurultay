Derleme, bilgisayarda eksik olan JDK 25 araç zinciri gerektiriyor, bu yüzden doğrulama yapılamıyor. Yapılan düzenlemeler basit olduğundan, nihai dosyayı kontrol edeceğim:

Tamamlandı. `MergeSelectionPane.java` dosyasındaki tablodan `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` sütunlarını ve artık kullanılmayan `LongColumn` import'unu kaldırdım.

Not: Derleme doğrulaması yapılamadı — proje JDK 25 toolchain istiyor ama bilgisayarda yok.