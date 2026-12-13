İnceleme tamam; hiçbir değişiklik yapmadım. Plan şu şekilde:

## Plan: Rotate aracının tablosundan "Last modified" sütununu kaldırma

**Mevcut durum**
- Sütun, `pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java:52`'de `super(...)` çağrısına `LongColumn.LAST_MODIFIED` olarak geçiriliyor (sütun başlığı i18n'de "Modified").
- `LongColumn.LAST_MODIFIED` enum'u `pdfsam-ui-components`'ta tanımlı ve **Extract ile Alternate Mix araçları da kullanıyor** — bu yüzden enum'a dokunmuyoruz, sadece Rotate'de kullanımı kaldırılıyor.
- `RotateSelectionPaneTest` sütunlara dair bir varsayım içermiyor; test güncellemesi zorunlu değil.

**Adımlar**
1. `RotateSelectionPane.java:49-52`: `super(...)` çağrısından `LongColumn.LAST_MODIFIED`'ı çıkar; geriye `LoadingColumn, FileColumn.NAME, LongColumn.SIZE, IntColumn.PAGES, PageRangesColumn` kalır. `LongColumn` import'u kalır (`LongColumn.SIZE` hâlâ kullanılıyor).
2. (Opsiyonel ama önerilir) `RotateSelectionPaneTest`'e tabloda başlığı "Modified" olan sütunun bulunmadığını doğrulayan bir test ekle.
3. Doğrulama:
   - `mvn -pl pdfsam-tools/pdfsam-rotate test`
   - `mvn -pl pdfsam-ui-components test` (dokunulmadı ama güvenlik için)

**Risk / etki**
- Değişiklik tek satırlık, diğer araçları etkilemez. i18n veya workspace kaydı (sütun listesi kaydedilmiyor) gerekmiyor.

Onay verirsen uygulayayım.