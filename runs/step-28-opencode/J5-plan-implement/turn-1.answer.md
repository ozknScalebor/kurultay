Plan hazır – hiçbir değişiklik yapmadım.

**Bulgu:** Rotate aracının dosya tablosu `RotateSelectionPane.java:49-52`'de kuruluyor; `LongColumn.LAST_MODIFIED` sütunu `MultipleSelectionPane`'in kurucusuna parametre olarak geçiliyor. Bu sütun diğer araçlarda (merge, extract, alternate-mix) da kullanıldığı için paylaşılan `LongColumn` tanımına dokunulmayacak.

**Plan:**
1. `pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java` (49-52. satırlar): `super(...)` çağrısından `LongColumn.LAST_MODIFIED` kaldırılacak ve `PageRangesColumn(...)` sonrasındaki artık virgül düzeltilecek.
2. `LongColumn` import'u kalacak – `LongColumn.SIZE` hâlâ kullanılıyor.
3. Test etkisi yok: `RotateSelectionPaneTest` sütunlara dokunmuyor, değişiklik gerektirmiyor.
4. Doğrulama: `mvn -pl pdfsam-tools/pdfsam-rotate test` ile modül testleri çalıştırılacak.

Onaylarsan uygulamaya geçerim.