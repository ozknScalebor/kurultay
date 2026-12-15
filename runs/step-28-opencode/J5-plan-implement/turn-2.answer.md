Çevrimdışı modda Maven bazı eklentileri bulamadı. Bilgisayara indirme yapmadan önce mevcut durumu kontrol edeyim:

Plan uygulandı:

- `RotateSelectionPane.java:49-51` – `LongColumn.LAST_MODIFIED` sütunu kaldırıldı, artık virgül düzeltildi; `LongColumn` import'u (`LongColumn.SIZE` için) korundu. Başka değişiklik gerekmedi.

**Test konusunda not:** `~/.m2/repository` neredeyse boş (3 girdi) ve `mvn -o` ile `maven-resources-plugin` bile çözümlenemiyor. Testleri çalıştırmak Maven'in bağımlılıkları internetten `~/.m2`'ye indirmesi gerekiyor; bunu yapmamı sağlayan bir yetki verirsen `mvn -pl pdfsam-tools/pdfsam-rotate test` ile doğrulayabilirim.