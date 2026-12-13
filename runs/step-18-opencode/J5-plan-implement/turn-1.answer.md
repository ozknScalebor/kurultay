İlgili dosyaları inceleyeyim, sonra plan çıkaracağım.

İnceledim, plan aşağıda. Henüz hiçbir şeyi değiştirmiyorum.

## Plan: Rotate aracından "Last modified" sütununu kaldırma

### Mevcut durum
- Sütun, `pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java:52` içinde, `MultipleSelectionPane` super constructor'ına geçilen `LongColumn.LAST_MODIFIED` ile ekleniyor.
- `LongColumn.LAST_MODIFIED` paylaşılan bir enum (`pdfsam-ui-components` içinde); Extract ve AlternateMix araçları da kullanıyor → **bu bileşene dokunulmayacak**.
- `RotateSelectionPaneTest` sütunlara doğrudan başvurmuyor; sadece `pageSelection` vs. kullanıyor.

### Yapılacak değişiklik (tek dosya)
`RotateSelectionPane.java` içinde:
1. 52. satırdaki `LongColumn.LAST_MODIFIED` argümanını kaldır; constructor çağrısı şöyle olacak:
   ```java
   super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
           IntColumn.PAGES,
           new PageRangesColumn(i18n().tr("Set pages you want to rotate (ex: 2 or 5-23 or 2,5-7,12-)")));
   ```
2. `LongColumn` import'u **kalacak** (`LongColumn.SIZE` hâlâ 49. satırda kullanılıyor).

### Doğrulama
- `mvn -pl pdfsam-tools/pdfsam-rotate test` (veya projenin kullandığı build komutu) ile rotate modülü testlerini çalıştır.
- Başka dokunulacak dosya/i18n anahtarı yok; değişiklik tek satırlık.

Onaylarsan uygulayayım.