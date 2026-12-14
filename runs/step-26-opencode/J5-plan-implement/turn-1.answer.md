## Plan: Rotate aracındaki dosya tablosundan "Modified" (Last modified) sütununu kaldırma

**Tespit:**
- Rotate aracının tablosu `RotateSelectionPane` içinde, `MultipleSelectionPane` kurucusuna column listesi verilerek oluşturuluyor: `pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java:48-53` — sondaki `LongColumn.LAST_MODIFIED` "Modified" sütununu ekliyor.
- `LongColumn.LAST_MODIFIED` tanımı ortak bileşende (`pdfsam-ui-components\...\selection\multiple\LongColumn.java:85`); merge, extract ve alternate-mix araçları da kullanıyor → **enum'dan silinmeyecek**, sadece Rotate'in listeden çıkarılacak.
- Rotate modülünde LAST_MODIFIED'a başka referans yok; `RotateSelectionPaneTest` sütunlara dokunmuyor.

**Yapılacak tek değişiklik:**
1. `RotateSelectionPane.java` kurucudaki `super(...)` çağrısından `LongColumn.LAST_MODIFIED` argümanını ve satırı kaldır:
   ```java
   super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
           IntColumn.PAGES,
           new PageRangesColumn(i18n().tr("Set pages you want to rotate (ex: 2 or 5-23 or 2,5-7,12-)")));
   ```
   (`LongColumn` importu kalıyor; `LongColumn.SIZE` hâlâ kullanılıyor.)

**Doğrulama:**
- `mvn -pl pdfsam-tools/pdfsam-rotate test` ile modül testlerini çalıştır (projede `mvnw` yok, Maven kurulu olmalı — kurulu değilse kurulumu sana bırakıp atlarım).

Onaylarsan değişikliği yaparım.