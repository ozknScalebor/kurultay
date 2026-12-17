Şimdi ana test dosyalarını okuyayım:

Şimdi hangi sınıfların test edilmediğini kontrol edeyim:

Evet, bayağı eksik var. Mevcut testler ana akışları iyi kapsıyor (taşıma, seçim, workspace kayıt/geri yükleme, drag&drop ile sır kaydırma) ama şu boşluklar göze çarpıyor:

**Hiç testi olmayan sınıflar**
- `ReverseColumn` – diğer tüm kolonların (File, Int, Long, Pace, PageRanges, SelectedPages, Loading) testi varken bunun yok.
- `IndexColumn` – dedicated test yok; sadece `SelectionTableTest.indexColumn` (SelectionTableTest.java:295) dolaylı bakıyor.
- `DuplicateSelectedEvent` ve `DuplicateType` – `MoveSelectedRequest`/`MoveType` testleri varken bunların event testleri yok.
- `TooltippedTableCell`, `TooltippedTextFieldTableCell` – test yok.

**SelectionTable davranışındaki boşluklar**
- **Duplicate mantığı fiilen test edilmemiş:** `onDuplicate` (SelectionTable.java:557) için TOP/BOTTOM/UP/DOWN senaryolarını çalıştıran test yok; tek ilgili test `duplicate()` comment'lenmiş (SelectionTableTest.java:382-389) ve `clearInvalidatesDuplicatedItems` sadece invalidate kontrolü yapıyor, çoğaltmanın doğru konuma eklenmesini doğrulamıyor.
- **"Set as pace for all" / `onSetPace`** (SelectionTable.java:615) hiç test edilmemiş – test tablosunda `PaceColumn` olmadığı için bu menü hiç oluşmuyor; `pageRangesForAllByContextMenu` karşılığı yok.
- **"Unlock selected" menü öğesi:** `ShowPasswordFieldPopupRequest` broadcast'i ve "ENCRYPTED satır yoksa disable" binding'i (SelectionTable.java:254) test edilmemiş; PasswordFieldPopup'ın kendi testi var ama tablodaki giriş noktası yok.
- **Dosya düşürme event'i:** drag&drop testleri (`dropsOnFirstIndex`, `scrollsTableWhenEdgeReached`) yalnızca `hoverIndex`/scroll'u doğruluyor; `onDragDropped`'ın `FilesDroppedEvent` yayınladığı (SelectionTable.java:525) test edilmiyor.
- **`hoverIndex` konumuna ekleme:** `onLoadDocumentsRequest` hover indexine ekleme yapıyor (SelectionTable.java:544); sadece hoverIndex==0 kontrolü var, ekleme konumu doğrulanmıyor.
- **Context menü disable durumları:** tek/çoklu/boş seçime göre menü öğelerinin enable/disable edilmesi (SelectionTable.java:187-338) hiçbir yerde assert edilmiyor.
- **Clipboard içeriği:** `copy()` (SelectionTableTest.java:547) sadece "boş değil" diyor; path/size/pages içeriğini doğrulamıyor.

Öncelik sırası bence: duplicate tipleri ve `onSetPace` (kullanıcı görür ama testi sıfır), sonra `ReverseColumn` ve drag&drop `FilesDroppedEvent`. İstersen bunları ekleyeyim.