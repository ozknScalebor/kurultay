Evet, birkaç eksik var. `SelectionTable` (pdfsam-ui-components\src\main\java\org\pdfsam\ui\components\selection\multiple\SelectionTable.java) ile üç test sınıfını (SelectionTableTest, SelectionTableWithoutMoveTest, SelectionTableWithoutDuplicateTest) karşılaştırdım:

**Belirgin eksikler:**

1. **Duplicate akışı test edilmiyor** – `duplicate()` testi yorum satırına alınmış (SelectionTableTest.java:382-389). `onDuplicate` (SelectionTable.java:557) hiçbir testte doğrudan doğrulanmıyor; `DuplicateSelectedEvent` için TOP/UP/DOWN/BOTTOM davranışlarını kontrol eden tek bir test yok (`clearInvalidatesDuplicatedItems` sadece menüyü açıyor).

2. **"Set as pace for all" hiç test edilmemiş** – `onSetPace` (SelectionTable.java:615) ve pace menü öğesi hiçbir yerde karşılığı yok; `SelectionTableTest` PaceColumn kullanmadığı için o menü hiç oluşmuyor. PageRanges için karşılığı var (pageRangesForAllByContextMenu), pace için yok.

3. **Klavye kısayolları test Edilmiyor** – Delete (kaldır), Ctrl+C (kopyala), Alt+oklar (taşı), Ctrl+U, Alt+1/2/3/4, Ctrl+R vb. tümü bağlam menüsü tıklamalarıyla test ediliyor; accelerator'lar hiçbir testle tetiklenmiyor.

4. **Sürükleme durumu negatif senaryoları** – `draggedIndices` (SelectionTable.java:496) başka tablo/uygulamadan gelen sürüklemeyi reddediyor ama bu guard test edilmiyor. Drag hover pseudo-class'ları (üst/alt çizgi göstergesi, SelectionTable.java:471-484) ve `stopAutoScrollIfNeeded` dalları da testsiz.

5. **showPasswordFieldPopup** – sadece tablodan açılma yolu dolaylı test ediliyor; `reqNode != this` dalı (SelectionTable.java:630-634, ör. toolbar'dan unlock) ve scene/owner null dalları test edilmiyor.

6. **saveStateTo eksik alanlar** – test dosya adlarını doğruluyor ama range/step/reverse değerlerinin kaydedildiğini kontrol etmiyor (SelectionTableTest.java:183-191). restoreStateFrom bunları kapsıyor, save tarafı kapsamıyor.

7. **SelectionChangedEvent içeriği** – sadece `isSingleSelection`/`isClearSelection` doğrulanıyor; `ofTotalRows` değeri ve seçim indeksleri doğrulanmıyor.

Küçük not: `fallbackRequest` testi (SelectionTableTest.java:131) `@Start` içindeki populate'in yayınladığı event'e dayanıyor; çalışıyor ama amaçdan bağımsız testlere göre kırılgan.

Move mantığı (MoveType, SelectionAndFocus) ise move paketinde oldukça iyi kapsanmış; asıl boşluk duplicate, pace ve dnd kenar durumlarında. İstersen bunlardan birini (ör. onDuplicate testlerini) ekleyebilirim.