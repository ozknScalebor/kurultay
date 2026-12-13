Plan (henüz hiçbir şey değiştirmiyorum):

1. **Tek değişiklik:** `pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java:52` — kurucudaki sütun listesinden `LongColumn.LAST_MODIFIED` argümanını ve ondan önceki virgülü kaldır. Sonuç şöyle olacak:
   ```java
   super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
           IntColumn.PAGES,
           new PageRangesColumn(i18n().tr("Set pages you want to rotate (ex: 2 or 5-23 or 2,5-7,12-)")));
   ```
   `LongColumn` import'u kalabilir çünkü `LongColumn.SIZE` hâlâ kullanılıyor.

2. **Dokunulacaklar yok:** `LongColumn.LAST_MODIFIED` tanımı (`LongColumn.java:85`) ve `ExtractSelectionPane` / `AlternateMixSelectionPane` gibi diğer araçların kullanımları aynen kalacak. `RotateSelectionPaneTest` sütun sayısı üzerine bir iddia içermiyor, test değişikliği gerekmiyor.

3. **Doğrulama:** `mvn -pl pdfsam-tools/pdfsam-rotate test` ile rotate modülü testlerini çalıştır.

Onay verirsen uygulayayım mı?