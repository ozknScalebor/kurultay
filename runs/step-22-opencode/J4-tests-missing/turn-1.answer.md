Evet, birkaç eksik var. `SelectionTable.java` ile testleri karşılaştırdım; öne çıkanlar:

**Önemli eksikler**
1. **`onDuplicate` hiç test edilmiyor** – `duplicate` testi yorum satırında (SelectionTableTest.java:382-389). `clearInvalidatesDuplicatedItems` "Duplicate" menüsünü açıyor ama alt öğeye (Up/Down/Top/Bottom) tıklamıyor, yani çoğaltma davranışı ve 4 `DuplicateType` hiç doğrulanmıyor.
2. **`onSetPace` / "Set as pace for all" yok** – `SetPageRangesRequest` için test var (satır 557) ama `SetPaceRequest` için hiç yok; halbuki test tablosu `PaceColumn` ile kurulmuş (satır 116-117).
3. **`fallbackRequest` testi işlevsiz görünüyor** (satır 131-141) – listener ekledikten sonra hiçbir işlem yapmadan `isHit()` doğruluyor; yüklemede yayımlanan `requestFallbackDestination` gerçekten test edilmiyor. Bu test büyük ihtimalle hatalı.
4. **hover indeksine araya ekleme** – `dropsOnFirstIndex` sadece `hoverIndex == 0` olduğunu kontrol ediyor; satırlar arasına dosya bırakınca items'ın o noktaya eklendiği test edilmiyor.

**İkincil eksikler**
- "Unlock selected" menü öğesinin `ShowPasswordFieldPopupRequest` yayımlaması ve şifreli olmayan satırda disable olması (binding, SelectionTable.java:254-258).
- Sürükleme sırasında placeholder'ın enable/disable olması (satır 515-523).
- `copySelectedToClipboard` içeriğinin formatı (yol, boyut, sayfa) – sadece boş olmadığı doğrulanıyor.
- Başka tablodan/gesture'dan gelen drag'in reddi (`draggedIndices` guard'ı, satır 496-500).
- `onMoveSelected`'da `SelectionAndFocus.NULL` durumu (ör. tek satırken UP).
- `SelectionChangedEvent.ofTotalRows` ve erişilebilirlik metninin güncellenmesi.

En kritik olanları 1 ve 2: davranış tamamen test dışı. İstersen bu testleri yazabilirim.