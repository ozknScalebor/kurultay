Evet, birkaç eksik gördüm. `SelectionTable.java` ile testlerini karşılaştırdım:

**Hiç test edilmeyen davranışlar**
- `onDuplicate` (SelectionTable.java:557): `duplicate` testi yorum satırında (SelectionTableTest.java:382-389). Duplicate Up yalnızca `clearInvalidatesDuplicatedItems` ile dolaylı tetikleniyor; TOP/BOTTOM/DOWN senaryoları ve `DuplicateSelectedEvent`/`DuplicateType` için ayrı test yok.
- `onSetPace` / "Set as pace for all" (SelectionTable.java:615): Test tablosu `PaceColumn` içermiyor, yani `hasPace` dalı (SelectionTable.java:201) ve `SetPaceRequest` hiç koşmuyor. `PaceColumnTest` sadece kolon değer çıkarımını test ediyor.
- "Unlock selected" menü itemı (SelectionTable.java:246): encrypted-disable binding'i, `ShowPasswordFieldPopupRequest` yayını ve `showPasswordFieldPopup`'daki anchor hesabı (`requestingNode == this` / değil dalları, scene/owner null durumları) test dışı. Popup yalnızca yükleme ikonuna tıklayarak dolaylı test ediliyor.
- `hoverIndex` ile ekleme konumu: `dropsOnFirstIndex` sadece hoverIndex'in 0 olduğunu doğruluyor; `onLoadDocumentsRequest`'ın dosyaları gerçekten o index'e eklediğini doğrulayan test yok.
- `saveStateTo`'da range/step/reverse alanlarının kaydı test edilmiyor (`onSaveWorkspace` sadece dosya adlarına bakıyor; restore tarafı ise testli).
- Sıralanmış tabloda `getSortOrder().clear()` davranışı (load/move/drag) test edilmiyor.

**Bozuk görünen test**
- `fallbackRequest` (SelectionTableTest.java:130): Dinleyiciyi ekledikten sonra hiç event yayınlanmıyor; fallback zaten `@Start` içinde `populate` sırasında yayınlanmış oluyor, yani `isHit()` her zaman false. Test başında bir `PdfLoadRequest` yayınlanmalı ya da `assertFalse` olmalı.

**Yapısal not**
- Sınıfın tamamı `@Tag("NoHeadless")` ve CI'da `excludedGroups=NoHeadless` ile hariç tutuluyor (pom.xml:52). Yani bu testler CI'da hiç koşmuyor; bozuk `fallbackRequest` bunun yüzünden fark edilmemiş olabilir.

**Küçük şeyler**
- `copy` sadece panonun boş olmadığını doğruluyor; "path, size, pages" formatı ve çoklu seçimle kopyalama doğrulanmıyor.
- Accessible text / role description güncellemeleri test edilmiyor (öncelik düşük).