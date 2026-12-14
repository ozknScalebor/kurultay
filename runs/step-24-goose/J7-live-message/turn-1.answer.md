Extract aracının dosya tablosunu buldum. `ExtractSelectionPane.java` içindeki sütun listesi: `NAME`, `SIZE`, `PAGES`, `LAST_MODIFIED`. Size sütununu kaldırıyorum:

Satır sonları (CRLF) farklı olabilir. Tek satırlık bir düzenleme deniyorum:

Düzenleme tamamlandı. Dosyanın son halini ve extract modülünde başka Size referansı olup olmadığını kontrol ediyorum:

Tamamlandı. **Extract aracının** dosya tablosundan **Size (Boyut)** sütununu kaldırdım.

## Yapılan değişiklik

**`pdfsam-tools\pdfsam-extract\src\main\java\org\pdfsam\tools\extract\ExtractSelectionPane.java`**

```java
// Önce
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
        IntColumn.PAGES, LongColumn.LAST_MODIFIED);

// Sonra
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME,
        IntColumn.PAGES, LongColumn.LAST_MODIFIED);
```

## Kontroller

- `LongColumn` import'u kaldırılmadı — tablodaki **Last Modified** (`LongColumn.LAST_MODIFIED`) sütunu hâlâ kullanıyor.
- Dosyadaki geri kalan `size` geçişleri (`ExtractToolPanel`'deki `input.size` telemetri anahtarı ve `ExtractParametersBuilderTest`'teki `getSourceList().size()` çağrısı) tablo sütunuyla ilgisiz, dokunulmadı.
- Extract modülünde Size sütununa bağımlı başka test/kod yok.