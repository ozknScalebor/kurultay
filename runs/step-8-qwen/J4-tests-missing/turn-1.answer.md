pdfsam-ui-components modülündeki seçim tablosunu ve testlerini bulup inceleyeceğim.

Ana sınıfı ve mevcut testleri okuyorum.

Her iki dosyanın kalan kısımlarını ve diğer ilgili testleri okuyorum.

Diğer varyant testlerini de okuyorum.

Birkaç doğrulama için test klasöründe arama yapıyorum.

Son bir kontrol — repo genelinde bu event'lerin başka yerde test edilip edilmediğine bakıyorum.

Evet, bence var. Mevcut durum oldukça iyi (~45 test), ama `SelectionTable.java` (768 satır) ile testleri karşılaştırınca özellikle şu boşluklar göze çarpıyor:

## Kritik boşluklar

**1. `onDuplicate` tamamen test edilmemiş** — `DuplicateSelectedEvent`'i (TOP/BOTTOM/UP/DOWN) repository genelinde hiçbir test yayınlamıyor. İlgili `duplicate` testi `SelectionTableTest.java:362`'de yorum satırına alınmış durumda; `clearInvalidatesDuplicatedItems` ise sadece alt menüyü açıp event yayınlamıyor. `reversed()` + `addFirst`/`add(index)` mantığı sıralama hatalarına açık, bu en önemli açık.

**2. `SetPaceRequest` / "Set as pace for all" yok** — `SetPaceRequest` hiçbir testte yok; ayrıca test victim'ında `PaceColumn` olmadığı için `initTopSectionContextMenu`'un `hasPace` dalı hiç çalıştırılmıyor (`SelectionTable.java:168-176`).

**3. Context menü enable/disable durumları** — `selectionChangedConsumer` zinciri (ör. "Set destination" yalnızca tek seçimde aktif, "Remove" boş seçimde pasif, "Document properties"/"Open" tek seçim gerektirir) hiçbir testte assert edilmiyor. WithoutMove/WithoutDuplicate testleri sadece menü öğesinin *varlığına* bakıyor.

**4. "Unlock selected" menü öğesi** — `SelectionTable.java:247-260`'taki ENCRYPTED bazlı disable binding'i ve `ShowPasswordFieldPopupRequest` yayını test edilmemiş. Sadece loading ikonuna tıklama yolu (`encryptedThrowsRequest`) kapsanıyor. `showPasswordFieldPopup`'ın konumlama dalları (`requestingNode == this` vs. diğer node) ve `scene == null` / owner gösterilmiyor korumaları da testsiz.

**5. Harici dosya sürükle-bırak → `FilesDroppedEvent`** — `onDragDropped` (`SelectionTable.java:551-556`) hiçbir testte assert edilmiyor; `MockFileExplorer`'lı iki test yalnızca görünürlük ve hoverIndex kontrol ediyor.

## Orta önemliler

**6. `hoverIndex` clamp mantığı** — `dropsOnFirstIndex` sadece `== 0` durumunu test ediyor; `hoverIndex > itemsCount` (sona ekleme) ve negatif durumlar testsiz. Ayrıca `hoverIndex` bir yükleme/bırakmadan sonra `-1`'e hiç sıfırlanmıyor — bayat index'le sonraki `PdfLoadRequest`'in yanlış yere ekleme yapması muhtemel; bu hem latent bug hem de test edilmeyi hak eden davranış.

**7. `onMoveSelected`'ın focus/scroll tarafı** — focus korunumu (`getFocusModel().focus`) ve `scrollTo` assert edilmiyor; çoklu seçim taşıması tablo seviyesinde yok (mantık `move` paketinde testli ama wiring değil).

**8. `draggedIndices` koruması** — başka tablo/uygulama örneğinden gelen dragboard'ın no-op olması gerektiği (`SelectionTable.java:509-514`) testsiz.

**9. Yukarı yönlü otoscroll** — `scrollsTableWhenEdgeReached` sadece aşağı kaydırmayı kapsıyor.

## Minör

Klavye kısayolları (accelerator'lar), clipboard kopyalama içeriğinin formatı (`copy()` sadece boş değil diye bakıyor), drag hover pseudo-class'ları, drag-view etiket metni ("1 file selected" vs. "{0} files selected"), erişilebilirlik metni güncellemesi, `restoreStateFrom`'da `input.N` anahtarının eksik olduğu durum.

Özetle: öncelik sırasıyla 1 (duplicate), 2 (pace) ve 6 (hoverIndex reset/clamp) en değerli eklemeler olur — duplicate ve pace tamamen ölü bölgeler, hoverIndex ise gerçek bir bug işaret ediyor. İstersen bu üçü için testleri yazabilirim.