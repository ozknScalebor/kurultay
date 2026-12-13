Çok satırlı eşleşme yine CRLF nedeniyle tutmadı; tek satırlık düzenlemelerle yapayım.

Beklendiği gibi ikinci satır (dangling) kaldı ve artık kullanılmayan `LongColumn` import'unu da silmem gerekiyor. İki düzenleme yapıyorum:

Şimdi kullanılmayan `LongColumn` import'unu kaldırıyorum:

Çok satırlı eşleşme bu CRLF dosyasında çalışmıyor. PowerShell ile tek satırlık (güvenli, ASCII dosya) filtreleme yapacağım. Önce dosyanın içindeki `LongColumn` geçen satırları ve ASCII olmayan içerik olup olmadığını doğrulayayım:

Dosya tamamen ASCII ve `LongColumn` yalnızca import satırında geçiyor — filtreleme güvenli:

Import temizlendi. Kurucu içinde artık fazla bir boş satır var (`super(...)` ile `}` arasında) — formatlamayı düzelteyim:

Dosya temiz durumda. Son kontrol: `LongColumn.LAST_MODIFIED`'ın diğer araçlarda kullanımı devam ediyor mu (enum'ı korumak için) ve extract modülünde başka LAST_MODIFIED referansı kalmadı mı:

✅ Tamamlandı. **"Last modified" sütunu da Extract aracının dosya tablosundan kaldırıldı.**

## Yapılan değişiklikler

**`pdfsam-tools/pdfsam-extract/src/main/java/org/pdfsam/tools/extract/ExtractSelectionPane.java`** (tek dosya):

```java
// Önce (önceki adımdan sonra)
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME,
        IntColumn.PAGES, LongColumn.LAST_MODIFIED);

// Sonra
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, IntColumn.PAGES);
```

Ek olarak:
- Artık kullanılmayan `import org.pdfsam.ui.components.selection.multiple.LongColumn;` satırı silindi (dosyada `LongColumn` referansı kalmadı).
- Düzenleme sırasında oluşan fazla boş satır temizlendi; format orijinal stille uyumlu.

## Doğrulamalar

- **Kalan sütunlar:** Loading, Name, Pages — varargs kurucu (`TableColumnProvider<?>...`, `columns.length > 0` şartı) hâlâ sağlanıyor.
- **Testler:** Extract modülünün testlerinde `LAST_MODIFIED` referansı yoktu; test değişikliği gerekmedi.
- **Diğer araçlar etkilenmedi:** `LongColumn.LAST_MODIFIED` Merge, Rotate, Alternate-Mix ve UI bileşen testlerinde kullanılmaya devam ettiği için enum korunmalı — sadece Extract panelinden çıkarıldı.
- **Derleme:** Ortamda JDK 25 toolchain olmadığından (yalnızca JDK 17 var) Maven derlemesi çalıştırılamıyor; değişiklik statik olarak doğrulandı (kullanılmayan import yok, tüm referanslar tutarlı).

Extract aracının tablosunda artık yalnızca **Name** ve **Pages** (ve yükleme göstergesi) sütunları var.