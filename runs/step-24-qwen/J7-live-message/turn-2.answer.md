Last modified sütununu da kaldırıp artık kullanılmayan `LongColumn` import'unu temizliyorum:

Import düzenlemesi eşleşmedi, dosyanın güncel halini okuyorum:

Import bloğu beklediğim gibi; paralel çağrı çakışmış olabilir. Şimdi tekrar deniyorum:

Şimdi modül testlerini tekrar çalıştırıp doğruluyorum:

Tamamlandı. Last modified sütunu da kaldırıldı.

**Değişiklik** (`pdfsam-tools/pdfsam-extract/src/main/java/org/pdfsam/tools/extract/ExtractSelectionPane.java`):

```java
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, IntColumn.PAGES);
```

Ayrıca artık kullanılmayan `import org.pdfsam.ui.components.selection.multiple.LongColumn;` satırını da sildim. Extract aracının tablosunda artık yalnızca Name ve Pages sütunları (ve yükleme göstergesi) var.

**Doğrulama:** `mvn -pl pdfsam-tools/pdfsam-extract test` — Tests run: 5, Failures: 0, Errors: 0. Pane'i kuran `ExtractSelectionPaneTest` dahil tüm testler geçti.