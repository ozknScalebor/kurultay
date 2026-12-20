Evet, birkaç eksik var. `SelectionTable.java` ile testleri karşılaştırdığımda:

**Belirgin eksikler:**

1. **Çoğaltma (duplicate) mantığı hiç test edilmiyor** – `SelectionTableTest.java:382-389`'daki tek `duplicate` testi yorum satırına alınmış. `onDuplicate` içindeki `DuplicateType.TOP/UP/DOWN/BOTTOM` davranışlarının hiçbiri kapsanmıyor (örn. UP'un en küçük seçili indeksi, DOWN'un max+1 kullanması). `clearInvalidatesDuplicatedItems` da "Duplicate" menüsünü açıp hiçbir alt menü öğesine tıklamıyor, yani fiilen çoğaltma olmuyor.

2. **`onSetPace` / "Set as pace for all" hiç test edilmemiş** – tüm repoda `SetPaceRequest` için tek bir test yok. `hasPace` bağlam menüsü dalı da çalışmıyor çünkü test kurulumunda `PaceColumn` yok (SelectionTableTest.java:116).

3. **`onLoadDocumentsRequest`'te hover indeksine ekleme** (SelectionTable.java:538-554) – `dropsOnFirstIndex` sadece `hoverIndex` değerini doğruluyor; o indekste belgelerin eklenmesi test edilmiyor.

4. **"Unlock selected" bağlam menüsü öğesi** (SelectionTable.java:246-259) – `ShowPasswordFieldPopupRequest` yayını ve şifreli öğe disable binding'i test edilmiyor (mevcut testler satırdaki kilit ikonuna tıklayarak açıyor).

5. **Pano kopyalama içeriği** – `copy` testi sadece panonun boş olmadığını kontrol ediyor; yol/boyut/sayfa formatı doğrulanmıyor.

6. **`showPasswordFieldPopup`'ın iki konumlandırma dalı** (istek düğümü tablo mu, başka mı) test dışı.

**Daha küçük eksikler:** `saveStateTo`'da range/step/reverse anahtarlarının kaydedildiği hiç doğrulanmıyor (sadece size + dosya adları), tabloya dosya bırakınca yayınlanan `FilesDroppedEvent` için iddia yok, ve otomatik kaydırmanın durdurulması (`stopAutoScrollIfNeeded`) yalnızca "kaydırma olur" yolu üzerinden test ediliyor.