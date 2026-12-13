Bakıyorum — önce pdfsam-ui-components içindeki seçim tablosunu ve mevcut testlerini bulayım.

Her iki dosyanın kalan kısımlarını da okuyayım.

Test kapsamını değerlendirmek için birkaç noktayı doğrulayayım — duplicate, pace ve dosya-dropping olaylarının başka testlerde karşılanıp karşılanmadığına bakıyorum.

Evet, birkaç eksik var. `SelectionTable.java` (768 satır) ile mevcut testleri karşılaştırdım — kapsanan kısım oldukça iyi (workspace save/restore, move/remove, context menü çoğu, drag-reorder, autoscroll), ama şu boşluklar göze çarpıyor:

## Önemli eksikler

1. **Duplicate (çoğaltma) hiç test edilmiyor** — `onDuplicate(DuplicateSelectedEvent)` içindeki 4 dal (TOP/UP/DOWN/BOTTOM) tamamen Coverage dışı. Orijinal `duplicate` testi `SelectionTableTest.java` içinde **comment out edilmiş**; `SelectionTableWithoutDuplicateTest` ise sadece menünün olmadığını doğruluyor. `DuplicateSelectedEvent` modülün hiçbir testinde broadcast edilmiyor. Oysa bu handler gerçek mantık içeriyor (reversed `addFirst`, min/max index hesabı) ve broadcast ile menüye dokunmadan rahatça test edilebilir (move testlerindeki gibi).

2. **"Set as pace for all" / `onSetPace` test edilmiyor** — Test victim'ı `PaceColumn` içermiyor (`SelectionTableTest.start()` içindeki kolon listesine bakın), dolayısıyla `hasPace` dalı ve `SetPaceRequest` handler'ı hiç çalışmıyor. `PaceColumnTest` sadece hücre değeri çıkarımını test ediyor. PageRanges muadili (`pageRangesForAllByContextMenu`) test edildiği için bu asimetri belirgin.

3. **Dosya drop → `FilesDroppedEvent` test edilmiyor** — Modülde `FilesDroppedEvent` için tek bir doğrulama yok. Mevcut drop testleri (`dropsOnFirstIndex`, `scrollsTableWhenEdgeReached`) satırlara drop yapıp reorder yolunu tetikliyor; tabloya/placeholder'a yapılan dosya drop'unda event broadcast eden `onDragDropped` yolu ve placeholder'ın enable/disable olduğu `onDragEntered`/`onDragExited` davranışı boşta.

4. **`hoverIndex` tabanlı ekleme yarım test edilmiş** — `dropsOnFirstIndex` sadece hover index'inin 0 olduğunu doğruluyor; ama asıl davranış olan "sonra yüklenen dosyaların o index'e **eklenmesi**" (`onLoadDocumentsRequest` içindeki `dropIndex` hesabı, negatif/taşan değer → sona ekle fallback'i) hiç iddia edilmiyor.

## Orta / düşük öncelik

5. **"Unlock selected" menü öğesi** — Ctrl+U item'ı, ENCRYPTED durumuna bağlı `disableProperty` binding'i ve tabloyu kaynak gösteren `ShowPasswordFieldPopupRequest` broadcast'i test edilmiyor. Popup'ın `requestingNode == this` ankor dalları (tablo merkezli konumlandırma) da bu yüzden coverage dışı — ikon tıklaması yalnızca diğer dali çalıştırıyor.

6. **Küçük olanlar:** drag-hover pseudo-class'ları (`drag-hovered-row-top/bottom`), başka tablodan gelen drag indekslerini reddeden `draggedIndices` guard'ı (javadoc'ta belgelenmiş bir davranış), item eklendikçe güncellenen accessible text, drag view snapshot'ı ("N files selected" etiketi). Bunlar görsel/kenar davranışlar; test maliyeti faydasını zorluyor.

Özetle: en değerli katkı 1–4 numaralar olur; özellikle duplicate testinin yorum satırı olmaktan çıkıp doğrudan event broadcast'iyle dört tip için test edilmesi bence ilk sırada gelmeli. İstersen bunlardan bir kısmını yazabilirim.