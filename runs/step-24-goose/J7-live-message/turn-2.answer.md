Şimdi artık kullanılmayan `LongColumn` import'unu kaldırıyorum:

Önce dosyanın satır sonu biçimini (CRLF/LF) doğrulayayım:

Dosya CRLF kullanıyor. Import kaldırmayı `\r\n` ile tekrar deniyorum:

Bir de açık `\r\n` kaçış dizileriyle deneyeceğim:

Çok satırlı eşleşme bu araçla çalışmıyor. Dosya saf ASCII olduğu için import satırını CRLF koruyarak PowerShell ile kaldırıyorum:

Son durumunu doğruluyorum:

Tamamlandı. **Last Modified** sütunu da kaldırıldı.

## Yapılan değişiklikler

**`pdfsam-tools\pdfsam-extract\src\main\java\org\pdfsam\tools\extract\ExtractSelectionPane.java`**

```java
// Önce
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME,
        IntColumn.PAGES, LongColumn.LAST_MODIFIED);

// Sonra
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME,
        IntColumn.PAGES);
```

Ayrıca artık hiç kullanılmayan `import org.pdfsam.ui.components.selection.multiple.LongColumn;` satırı da silindi.

## Doğrulamalar

- Tabloda kalan sütunlar: **Yükleme göstergesi (LoadingColumn)**, **Name** (`FileColumn.NAME`) ve **Pages** (`IntColumn.PAGES`).
- Extract modülünde `LongColumn` referansı kalmadı (`findstr` ile tarandı, sonuç yok).
- Dosyanın CRLF satır sonları korundu (62 → 61 satır, hepsi CRLF), dosya ASCII olduğu için kodlama değişikliği riski yok.