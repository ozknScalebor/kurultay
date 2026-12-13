`Last modified` sütununu da kaldırıyorum — bu kez `LongColumn` importu da kullanımsız kalacak, onu da sileceğim (merge'deki kalıpta olduğu gibi):

Şimdi derleyip testleri çalıştırayım (placeholder'ı önce tazeliyorum):

Testler geçti (çıkış kodu 0). Bellekteki sütun durumunu güncelleyeyim:

Tamamlandı. Extract aracının dosya tablosundan `Last modified` sütunu da kaldırıldı.

**Değişiklik** — `pdfsam-tools\pdfsam-extract\src\main\java\org\pdfsam\tools\extract\ExtractSelectionPane.java`:

```java
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, FileColumn.FOLDER,
        IntColumn.PAGES);
```

- `LongColumn.LAST_MODIFIED` listeden çıkarıldı; kalan sütunlar: Loading, Name, Folder, Pages.
- `LongColumn` importu artık kullanılmadığı için silindi (merge ile aynı durum).

**Doğrulama:** `type nul > ...Messages_iw.properties && mvn -q -P-ci-javafx-provided -am -pl pdfsam-tools/pdfsam-extract -Dtest=ExtractSelectionPaneTest,ExtractParametersBuilderTest,ExtractOptionsPaneTest -Dsurefire.failIfNoSpecifiedTests=false test` → çıkış kodu 0, üç test sınıfı geçti.

Artık extract'in tablosu merge ile aynı sütun setinde: Name, Folder, Pages.