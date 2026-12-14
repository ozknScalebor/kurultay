Baktım; genel kapsam iyi ama birkaç eksik var (SelectionTable.java'ya karşı SelectionTableTest ve varyantlarını karşılaştırdım):

- **Duplicate akışı hiç test edilmemiş**: `onDuplicate`'in 4 türü (TOP/UP/DOWN/BOTTOM) için tek test yorum satırında kalmış (SelectionTableTest.java:382-389). `clearInvalidatesDuplicatedItems` ise menüyü açıp hiçbir `DuplicateSelectedEvent` yayınlamıyor.
- **Pace akışı sıfır kapsama**: "Set as pace for all" menü dalı (SelectionTable.java:201-210) ve `onSetPace` (SelectionTable.java:614-617) testlerde hiç geçmiyor; test tablosuna PaceColumn eklenmediği için `hasPace` dalı hiç çalışmıyor.
- **"Unlock selected" menü öğesi** (SelectionTable.java:246-259): `ShowPasswordFieldPopupRequest` yayını ve encrypted-disable binding'i test edilmemiş (sadece DTO validasyonu ve kilit ikonuna tıklama testli).
- **hoverIndex ile ekleme**: `dropsOnFirstIndex` sadece `hoverIndex == 0` olduğunu doğruluyor; `onLoadDocumentsRequest`'in belgeleri gerçekten o indekse eklediğini test eden yok (SelectionTable.java:542-547).
- **`showPasswordFieldPopup` dalları** (SelectionTable.java:620-638): `requestingNode == table` / başka node ayrımı ve scene/window null korumaları test edilmemiş.
- **Yabancı drag guard'ı**: `draggedIndices`'in başka tablo/uygulamadan gelen sürüklemeleri yok sayması (SelectionTable.java:496-500) test edilmemiş.
- **Bonus bulgu**: `fallbackRequest` testi (SelectionTableTest.java:131-141) bozuk görünüyor — listener kaydedildikten sonra hiç olay yayınlanmadan `isHit()` assert ediliyor; fallback yayınımı zaten `@Start` sırasında, kayıttan önce oluyor. Bu haliyle ya her koşuda fail olur ya da hiçbir şeyi ölçmüyor.
- Daha küçük şeyler: menü kısayolları (accelerator'lar) ve items değişince accessible text güncellemesi (SelectionTable.java:166-167) doğrulanmıyor.

İstersen bunlardan bir kısmını (ör. duplicate + pace) test olarak ekleyebilirim.