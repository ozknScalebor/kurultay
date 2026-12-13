Extract aracının dosya tablosunu bulup Size sütununu kaldıracağım. Önce ilgili kodu inceleyeyim.

Buldum: `ExtractSelectionPane.java` 46. satırda tablo `LongColumn.SIZE` ile oluşturuluyor. Dosyayı ve test dosyasını okuyayım.

Şimdi test dosyasını kontrol edeyim:

Test dosyası SIZE sütununa doğrudan başvurmuyor. Değişikliği yapıyorum — `LongColumn.SIZE` kaldırılıyor, kullanılmayan `LongColumn` import'u da siliniyor:

`LongColumn.LAST_MODIFIED` hâlâ kullanıldığı için import kalmalı — dosyayı doğrulayayım:

Kod değişikliği tamam. Şimdi hafızadaki Windows derleme ayarlarıyla (JDK 25, CI env temizlemesi, antrun skip) extract modülünün derleyip testlerini çalıştırayım:

Tamamlandı. Testler başarıyla geçti (Exit Code: 0; çıktıdaki `ERROR ...::apply - message` satırı, kasıtlı hata senaryosunu test eden `conversionException` testinden beklenen bir kayıt).

Yapılan değişiklik:

- `pdfsam-tools/pdfsam-extract/src/main/java/org/pdfsam/tools/extract/ExtractSelectionPane.java` — tablo sütunlarından `LongColumn.SIZE` kaldırıldı. Tablo artık Loading → Name → Pages → Last Modified sütunlarını gösteriyor. `LongColumn` import'u korundu çünkü `LongColumn.LAST_MODIFIED` hâlâ kullanılıyor.

```java
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, IntColumn.PAGES,
        LongColumn.LAST_MODIFIED);
```

Doğrulama: `mvn -pl pdfsam-tools/pdfsam-extract test` (JDK 25, `-Dmaven.antrun.skip=true`) — derleme ve tüm testler geçti. `ExtractSelectionPaneTest` SIZE sütununa doğrudan başvurmadığı için test tarafında değişiklik gerekmedi.