Evet, birkaç eksik var. `SelectionTableTest` ve ilgili testlere baktım; göze çarpanlar:

**Önemli eksikler**
- **Duplicate akışı hiç test edilmemiş**: `onDuplicate` (SelectionTable.java:557) ve 4 yönü (TOP/UP/DOWN/BOTTOM) için geçerli test yok. `SelectionTableTest`'teki tek `duplicate` testi yorum satırında (satır 382-389); `clearInvalidatesDuplicatedItems` menüyü açıyor ama işlemi tamamlamıyor. `DuplicateSelectedEvent`/`DuplicateType` için test sınıfı da yok (tüm repoda grep boş).
- **"Set as pace for all" / `onSetPace`** (SelectionTable.java:615): hiçbir testte geçmiyor; test victim'ı PaceColumn'suz kurulduğu için o menü öğesi testlerde hiç oluşmuyor. Muadili `pageRangesForAllByContextMenu` var ama pace karşılığı yok.
- **"Unlock selected" menü öğesi** (SelectionTable.java:246): disable binding'i (yalnızca ENCRYPTED satır seçiliyken aktif) ve `ShowPasswordFieldPopupRequest` yayını doğrulanmıyor; popup yalnızca yükleme-sütunu ikonu üzerinden dolaylı test ediliyor.
- **Menü öğelerinin enable/disable davranışı**: `selectionChangedConsumer`'a bağlanan öğeler (Set destination, Document properties, Open, Open Folder, Copy) tek/çok/hiç seçime göre hiçbir testte kontrol edilmiyor.
- **Dışarıdan dosya bırakma**: `FilesDroppedEvent` yayını hiçbir testte verify edilmiyor; boş tabloya/placeholder'a bırakma ve placeHolder disable mantığı (onDragEntered/onDragExited) test dışı. `dropsOnFirstIndex` yalnızca `hoverIndex == 0`'a bakıyor; hover index'e göre *araya ekleme sırasını* doğrulayan test yok.
- **İç satır sürüklemenin eksik dalları**: tek satırı yukarı sürükleme ("we dropped up" dalı, SelectionTable.java:431), sürüklenen satırın kendi üstüne bırakılması (`isDraggedOnOtherRow` false durumu), hover pseudo-class'ların (drag-hovered-row-top/bottom) set/clear edilmesi.

**Şüpheli test**
- `fallbackRequest` (SelectionTableTest.java:130): dinleyiciyi kaydettikten sonra hiçbir olay yayınlamıyor ve hemen `isHit()` doğruluyor. Fallback isteği `@Start`'ta, dinleyici kaydedilmeden önce yayınlandığı için bu test olduğu haliyle hiçbir şeyi doğrulamıyor gibi görünüyor (diğer testlerdeki kalıp: kaydet → aksiyon → assert).

**Küçük olanlar**: `copy` testi içeriğin yalnızca boş olmadığını doğruluyor (format/sıra değil); `saveStateTo`'nun range/step/reverse anahtarlarını yazdığı hiç assert edilmemiş.

En kritik olanlar bence Duplicate ve Pace; ikisi de gerçek iş mantığı barındırıyor ve hiçbir güvence yok. İstersen bu eksikler için testler yazabilirim.