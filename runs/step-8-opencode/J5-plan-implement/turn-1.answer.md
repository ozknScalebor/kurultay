Plan (henüz değişiklik yapmıyorum):

**Mevcut durum:** Döndürme aracının tablosu `RotateSelectionPane.java:49-52` içinde, sütunlar şöyle tanımlı: `LoadingColumn, FileColumn.NAME, LongColumn.SIZE, IntColumn.PAGES, PageRangesColumn, LongColumn.LAST_MODIFIED`.

**Plan:**
1. `pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java` dosyasında:
   - Yapıcıdan (constructor) `LongColumn.LAST_MODIFIED` argümanını kaldır (52. satır).
   - `LongColumn` import'unu kaldır (25. satır; dosyada tek kullanım orası).
   - `LongColumn.SIZE` (Boyut) sütunu kalıyor — istersen onu da kaldırabiliriz, söyle yeter.
2. Testler: `RotateSelectionPaneTest.java` sütunlara dair bir iddia (assertion) içermiyor, test değişikliği gerekmiyor.
3. Doğrulama: `mvn -pl pdfsam-tools/pdfsam-rotate test` ile modül testlerini çalıştır.
4. Diğer araçlar (merge, extract, alternate-mix) aynı sütunu kullanıyor — onlara dokunmuyoruz, sadece Rotate etkilenir.

Onaylarsan uygularım.