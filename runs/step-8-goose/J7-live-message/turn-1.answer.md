Şu anda yalnızca bir `clock` uygulaması var, bu yüzden "Extract aracı" büyük olasılıkla `pdfsam` projesindeki bir modülü ifade ediyor. Proje yapısını inceleyeyim.

Bu pdfsam projesidir; `pdfsam-extract` bağımsız aracını içerir. "Dosya tablosundaki Boyut sütunu" muhtemelen paylaşılan seçim tablosu bileşeninde tanımlanmıştır. Boyut sütununun nerede tanımlandığını bulayım.

Sembolik bağlantı dizinleri olarak görünüyorlar. Doğrudan kabuk üzerinden keşfedeyim.

Extract aracı `pdfsam-tools\pdfsam-extract` konumunda yer alıyor. İçeriğini inceleyeyim.

`ExtractSelectionPane`, tabloyu `NAME`, `SIZE`, `PAGES` ve `LAST_MODIFIED` sütunlarıyla oluşturuyor. Testi ve sütun enum tanımlarını da kontrol edeyim.

Test herhangi bir SIZE kolonuna atıfta bulunmuyor. `LongColumn`/`FileColumn` tanımlarını içeren gerçek UI bileşenleri dizinini bulayım.

Değişiklik `ExtractSelectionPane` içinde lokaldir. `MultipleSelectionPane`/`SelectionTable` öğesine hızlıca bir bakış atalım, böylece sütun bağımsız değişkenlerinin nasıl kullanıldığını teyit edelim ve boyut değerinin koşullu olarak hesaplanıp hesaplanmadığını görelim.

`SelectionTable` sütunları generically ekler, yani extract tool'un kendi pane'inden `LongColumn.SIZE`'ın kaldırılması minimal ve doğru değişikliktir. Uyguluyorum:

Muhtemelen satır sonu farkı (CRLF). Tam satırları kontrol edeyim:

CRLF line endings caused the mismatch. I'll edit within a single line to avoid the issue:

Düzenlemeyi doğrulayayım:

Done. The Size column has been removed from the Extract tool's file table.

## What changed

**File:** `pdfsam-tools\pdfsam-extract\src\main\java\org\pdfsam\tools\extract\ExtractSelectionPane.java`

The selection table was built with these columns:

```java
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
        IntColumn.PAGES, LongColumn.LAST_MODIFIED);
```

and is now:

```java
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME,
        IntColumn.PAGES, LongColumn.LAST_MODIFIED);
```

## Notes

- I first checked whether "Extract aracı" referred to a Goose app, but only `clock` exists — so this change targets the `pdfsam-extract` tool in this project.
- The `LongColumn` import remains in use (`LongColumn.LAST_MODIFIED`), so no import cleanup was needed.
- `SelectionTable` adds columns generically from the varargs array, so no shared UI code needed changes.
- The existing `ExtractSelectionPaneTest` doesn't reference the Size column, so no test updates were required.
- Other tools (merge, split, etc.) that still use `LongColumn.SIZE` are untouched — the change is scoped to the Extract tool only.