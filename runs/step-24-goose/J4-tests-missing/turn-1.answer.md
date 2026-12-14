Dizin ağacı eksik görünüyor, daha derine bakayım:

Dosyalar ağaçta görünmüyor, kabuk ile listeleyeyim:

Şimdi ana sınıf `SelectionTable.java` ile test sınıfını okuyayım:

Ana sınıfı ve mevcut testi inceledim. Birkaç yardımcı sınıfın kapsam durumunu da doğrulayayım:

`findstr` hiçbir test dosyasında bu sınıflara rastlamadı. `HitTestListener`'ın varsayılan durumunu ve `fallbackRequest` testinin gerçekten anlamlı olup olmadığını doğrulayayım:

Şaşırtıcı bir durum var: `HitTestListener` `hit=false` ile başlıyor, yani `fallbackRequest` testi.broadcast olmadan `assertTrue(listener.isHit())` diyor. Tam dosyayı ve git durumunu kontrol edeyim:

`HitTestListener` `hit=false` ile başlıyor — bu, `fallbackRequest` testinin önemli olduğunu doğruluyor. Bu checkout'un upstream'den farklı olup olmadığını görmek için GitHub'daki orijinal testle karşılaştırayım:

İki test de ("fallbackRequest", "itemsAdded") dinleyiciyi olay yayınından *sonra* kaydediyor gibi görünüyor; eventstudio'nun davranışını kaynaktan doğrulamam lazım:

`onLoadDocumentsRequest` sonunda `eventStudio().broadcast(loadEvent);` istasyon belirtmeden çağrılıyor. eventstudio'nun istasyon semantiğini kesinleştirmek için jar'ı bulup inceleyeyim:

Semantiği çözmek için `SingleSelectionPaneTest`'teki benzer kalıplara bakayım:

Karar vermeden önce şüphelendiğim iki testi satır numaralarıyla bir daha okuyayım:

Ağ erişimi proxy'den engellendi ama web-search skill'inin kendi çıkış yolu olabilir; upstream ile karşılaştırmayı bir deneyeyim:

Analizi tamamladım. `SelectionTable.java` (~700 satır) ile `SelectionTableTest.java`'yı satır satır karşılaştırdım. Kısa cevap: **evet, belirgin eksikler var** — hem hiç test edilmeyen davranışlar hem de bir şüpheli/bozuk görünen testler.

## 1. Hiç test edilmeyen davranışlar

**En önemli eksik: `onDuplicate`.** Testteki tek `duplicate` testi yorum satırına alınmış. `clearInvalidatesDuplicatedItems` adında "Duplicate" menüsüne tıklıyor ama alt menü öğesini seçmediği için çoğaltma aslında hiç tetiklenmiyor. Yani TOP/UP/DOWN/BOTTOM dördü için de `onDuplicate` mantığı test edilmiyor. Oysa karşılaştırın: move tarafı için `MoveTypeTest`, `MoveSelectedRequestTest`, `SelectionAndFocus` testleri var; çoğaltma tarafında `DuplicateSelectedEvent`/`DuplicateType` için **hiç test yok**.

**`onSetPace` + "Set as pace for all" menüsü.** Test kurulumundaki victim'a `PaceColumn` eklenmemiş → bu menü hiç oluşmuyor, handler hiç çağrılmıyor. `PaceColumnTest` yalnızca kolon mekaniğini (observable value, comparator) deniyor; `SetPaceRequest` için de test yok. (`onSetPageRanges` ise `pageRangesForAllByContextMenu` ile kapsanmış — asimetri burada.)

**Harici dosya sürükle-bırak.** `dropsOnFirstIndex` yalnızca `hoverIndex == 0`'ı doğruluyor; `onDragDropped`'ın `FilesDroppedEvent` yayını hiçbir testte assert edilmiyor. Placeholder'ın drag-entered/exited'daki enable/disable'u da doğrulanmıyor.

**Satır taşıma guard'ları.** Başka bir tablodan/uygulamadan gelen sürüklemelerin reddi (`draggedIndices` boş döner) ve satırın kendi üzerine bırakılması (`isDraggedOnOtherRow`) test edilmiyor.

**Hover konumuna ekleme.** `onLoadDocumentsRequest`'teki `dropIndex` mantığı (hoverIndex'e göre araya ekleme), sıralama temizleme ve odak korunması doğrulanmıyor.

**Bağlam menüsü durum yönetimi.** Menü *eylemleri* test ediliyor ama enable/disable mantığı hiçbir yerde assert edilmiyor: "Set destination"/"Document properties"/"Open" yalnızca tek seçimde, "Copy" temiz seçimde kapalı olmalı; "Unlock selected"ın ENCRYPTED durumuna bağlı binding'i; move öğelerinin `canMove` durumları. Klavye kısayolları (accelerator'lar) da hiç test edilmemiş.

**Daha küçük olanlar:** panoya kopyalama içeriği yalnızca "boş değil" olarak denetleniyor (`yol, boyut, sayfa` formatı değil); `saveStateTo` tarafında `range/step/reverse` anahtarları hiç assert edilmiyor (yalnızca restore tarafı var); autoscroll'un yukarı yönü; `showPasswordFieldPopup`'da `requestingNode != tablo` dalındaki konumlandırma matematiği; `restoreStateFrom`'da `size>0` iken dosya girdisi eksik olan atlama davranışı.

## 2. Bozuk/şüpheli görünen mevcut testler

- **`fallbackRequest`**: Dinleyiciyi kaydedip hiç olay yayınlamadan `assertTrue(listener.isHit())` diyor. `HitTestListener` `hit=false` ile başlıyor — bu haliyle test ya kesin düşer ya da hiçbir şeyi doğrulamaz. Amaçlanan (`PdfLoadRequest` yayınlanınca fallback destination'ın yayınlanması) gerçekleşmiyor; test gövdesinde bir `PdfLoadRequest` yayını eksik görünüyor.
- **`itemsAdded`**: Mock dinleyici, `@Start` popülasyonundan *sonra* ekleniyor ve gövdede yeni yayın yok → `verify(listener).onEvent(any())` 0 çağrı görür. Tutarlılık kanıtı olarak: `encryptedThrowsRequest`'teki `times(2)` (popup yayını + tablonun yeniden yayını) tam eşleşiyor; yani bus senkron çalışıyor, bu iki test bu haliyle bir şeyi kanıtlamıyor.
- **`logEventOnclickOn`**: Gövde `iconsAreShown` ile birebir aynı (kopya); adına rağmen hiçbir log olayını doğrulamıyor.
- **`clearInvalidatesDuplicatedItems`**: Adına rağmen çoğaltma yapmadığı için (yukarıdaki gibi) asıl iddia edilen zincir doğrulanmamış oluyor.

Not: Bu ortamda ağ ve Maven deposu olmadığı için testleri çalıştıramadım, upstream ile de diff alamadım — yukarıdaki iki madde koddan çıkardığım mantıksal sonuç; CI'ınızda bu iki testin gerçekten koştuğunu/geçtiğini kontrol etmenizi öneririm.

## 3. Tabloya bitişik aynı pakette

`IndexColumn`, `ReverseColumn`, `TooltippedTableCell`, `TooltippedTextFieldTableCell`, `ToolbarButton` için doğrudan test yok (bazıları dolaylı kapsanıyor: `indexColumn()`, `editCommitOnFocusLost`). Ayrıca `single` paketindeki `TaskParametersBuilderSingleSelectionPane` test edilmemiş.

## Önerdiğim öncelik sırası

1. `duplicate` testini geri getirin (4 yön için parametrik test) + `DuplicateType` birim testi
2. `PaceColumn`'lu bir victim varyantı ekleyip `onSetPace` + menüyü kapsayın
3. `dropsOnFirstIndex`'e bir `FilesDroppedEvent` dinleyicisi eklemek tek satır, hemen kapanır
4. `fallbackRequest`/`itemsAdded`'daki eksik yayın satırlarını düzeltin
5. Menü durum testleri (özellikle "Set destination" tek-seçim kuralı ve unlock-ENCRYPTED binding'i)

İsterseniz bu eksikler için somut TestFX testlerini (mevcut `WaitForAsyncUtils` + `ClearEventStudioExtension` kalıplarına uyarak) yazabilirim — hangisinden başlayalım?