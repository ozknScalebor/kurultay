İnceledim; plan şu (henüz hiçbir şey değiştirmedim):

**Değiştirilecek tek dosya:**
`pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java:49-52`

- Tabloya sütunlar `MultipleSelectionPane` yapıcısına varargs olarak geçiriliyor (MultipleSelectionPane.java:56-57). Yapıcı çağrısının sonundan `LongColumn.LAST_MODIFIED` kaldırılacak; geriye `LoadingColumn, FileColumn.NAME, LongColumn.SIZE, IntColumn.PAGES, PageRangesColumn` kalır (en az 1 sütun şartı sağlanır).
- `LongColumn` import'u **kalacak**, çünkü aynı satırda `LongColumn.SIZE` hâlâ kullanılıyor.

**Test tarafı:**
`RotateSelectionPaneTest.java` sütunlara ya da sütun sayısına doğrudan başvurmuyor; büyük olasılıkla test değişikliği gerekmez.

**Doğrulama adımı:**
Değişiklik sonrası rotate modülünün derlenmesi ve testlerinin koşması (ör. Maven ile `pdfsam-tools/pdfsam-rotate` modülü testleri).

Onaylarsan değişikliği yaparım.