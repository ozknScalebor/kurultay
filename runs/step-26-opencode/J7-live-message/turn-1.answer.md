The Size column comes from `LongColumn.SIZE` in the Extract tool's file table. I'll remove it:

Tamamlandı. `ExtractSelectionPane`'in (pdfsam-tools\pdfsam-extract\src\main\java\org\pdfsam\tools\extract\ExtractSelectionPane.java:46) dosya tablosundan `LongColumn.SIZE` kaldırıldı; `LongColumn` import'u hâlâ `LAST_MODIFIED` için kullanıldığından kalıyor, testlerde Size sütununa referans yok.