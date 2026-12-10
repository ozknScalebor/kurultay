## Finding

Evet, eksikler var. `pdfsam-ui-components` seçim tablosu paketi genel olarak iyi test edilmiş durumda (16 test sınıfı, `SelectionTableTest` 692 satır), ancak davranışsal olarak hiç test edilmemiş kodlar mevcut:

**Yüksek değerli boşluklar:**
1. **`SelectionTable.onDuplicate(DuplicateSelectedEvent)`** (SelectionTable.java:557-575) — TOP/BOTTOM/UP/DOWN dört kolun hiçbiri test edilmiyor. Tek doğrudan test olan `duplicate()` yorum satırına alınmış (SelectionTableTest.java:382-389); `clearInvalidatesDuplicatedItems` ise "Duplicate" menüsünü açıp alt menü öğesine tıklamadığı için `onDuplicate`'i hiç tetiklemiyor.
2. **`SelectionTable.onSetPace(SetPaceRequest)`** (SelectionTable.java:614-617) — test yok (`onSetPageRanges` için `pageRangesForAllByContextMenu` var, pace için karşılığı yok; test kodunda `SetPaceRequest` hiç geçmiyor).
3. **`onLoadDocumentsRequest` içindeki hover-index'e göre ekleme** (SelectionTable.java:538-554, `dropIndex` hesabı 544) — `hoverIndex` testlerde hiç kullanılmıyor; sadece sona ekleme (`itemsAdded`) doğrulanıyor.
4. **Dışarıdan dosya sürükle-bırak yolu** — `onDragDropped` → `FilesDroppedEvent` yayını (SelectionTable.java:525-530) test edilmiyor; `FilesDroppedEvent` test kodunda hiç geçmiyor.
5. **`MultipleSelectionPane`** — tek test var (`totalIsUpdated`). Eksik: kolonsuz kurulumun reddi (`requireArg`, MultipleSelectionPane.java:58), `toolBinding()`, `saveStateTo`/`restoreStateFrom` delegasyonu (105-112) ve total etiketinin Duplicate/Remove/Clear olaylarında yeniden hesaplanması (75-82).
6. **`TaskParametersBuilderSingleSelectionPane.apply()`** (TaskParametersBuilderSingleSelectionPane.java:47-56) — test yok: geçerli durumda `builder.source(...)`, geçersizde `onError` yolu.
7. **`ReverseColumn`** (ReverseColumn.java) — hiç test yok; diğer tüm kolonların (File, Int, Long, Pace, PageRanges, SelectedPages, Loading) testi var.
8. **`SelectionTable.saveStateTo`** — `input.range.N`, `input.step.N`, `input.reverse.N` anahtarları yazılıyor (SelectionTable.java:649-662) ama `onSaveWorkspace` yalnızca size ve yol anahtarlarını doğruluyor (SelectionTableTest.java:183-191).

**Bilinçli olarak kapsam dışı (düşük değer / dolaylı karşılanıyor):** `SelectionTableToolbarTest.add()` zaten boş ve "file chooser test edilemiyor" TODO'su var (SelectionTableToolbarTest.java:97-100); `IndexColumn` ve `TooltippedTextFieldTableCell` dolaylı olarak `indexColumn` ve `editCommitOnFocusLost` testleriyle karşılanıyor; `RemoveSelectedEvent`/`SetPageRangesRequest`/`DuplicateSelectedEvent` gibi basit kayıtların kendi unit testleri marjinal değer taşıyor.

Kullanıcı onayı: yüksek değerli boşluklar kapsamı seçildi ve `FilesDroppedEvent` yolu için küçük test edilebilirlik refactor'u kabul edildi.

## Goal

Seçim tablosundaki 8 davranışsal boşluk kapatılır: `SelectionTable`'ın duplicate/pace/hover-index/dosya-bırakma yolları, `MultipleSelectionPane`'in sözleşmesi, `TaskParametersBuilderSingleSelectionPane` ve `ReverseColumn` test altına alınır; üretim kodunda yalnızca davranış-nötr küçük bir refactor yapılır.

## Steps

1. **`SelectionTable.java` — küçük refactor:** `onDragDropped()` consumer'ının gövdesini paket-görünürlüklü `void dropFiles(List<File> files)` metoduna taşı; consumer yalnızca `dropFiles(e.getDragboard().getFiles())` + `e.setDropCompleted(true)` yapsın. Davranış birebir aynı kalır, yayın doğrudan test edilebilir hale gelir.
2. **`SelectionTableTest.java` — yeni testler:** (a) `duplicateTop/Up/Down/Bottom`: robot ile satır seç, `DuplicateSelectedEvent`'i `WaitForAsyncUtils.waitForAsyncFx` ile yayınla, `fileNames()` yardımcısıyla yerleşimi doğrula (menü gezinmesi yerine event yayını — `moveSelected` testindeki gibi; yorum satırındaki `duplicate()` testinin yerine geçer); (b) `setPaceForAll`: `SetPaceRequest("4")` yayını → tüm satırların `pace`'i "4"; (c) `loadRequestInsertsAtHoverIndex`: `victim.getHoverIndex().set(1)` + tek dosyalık `PdfLoadRequest` → yeni öğe index 1'e eklenir, `hoverIndex` -1 iken sona eklenir; (d) `filesDroppedEventBroadcast`: `victim.dropFiles(List.of(file))` → `FilesDroppedEvent` dinleyicisi hit, `toolBinding()=MODULE`, `acceptMultipleFiles=true`, dosya listesi eşleşir; (e) `onSaveWorkspace` testine `range/step/reverse` anahtarlarının doğrulaması eklenir.
3. **`MultipleSelectionPaneTest.java` — yeni testler:** kolonsuz constructor → `IllegalArgumentException`; `toolBinding()`; `saveStateTo`/`restoreStateFrom` tabloya delege eder (aynı `victiminput.*` anahtarları); Duplicate/Remove/Clear olaylarından sonra `#total-label` değerinin yeniden hesaplandığı (pane'in `Integer.MAX_VALUE` önceliğiyle tablodan sonra çalıştığı için deterministik).
4. **`TaskParametersBuilderSingleSelectionPaneTest.java` (yeni dosya):** `@TempDir`'de gerçek dosya ile alanı doldurup validate et → `apply(mock builder, onError)` `builder.source(descriptor.toPdfFileSource())` çağırır, `onError` hit olmaz; var olmayan yol ile → `onError` `tr("The selected PDF document is invalid")` mesajıyla hit olur, `builder.source` çağrılmaz.
5. **`ReverseColumnTest.java` (yeni dosya):** `PaceColumnTest` stilinde — `getColumnTitle()` `tr("Reverse")`, `getTableColumn()` hücre değer fabrikası satırın `reverse` property'sini döndürür, kolon düzenlenebilir.

## Checks

- `mvn --batch-mode --update-snapshots -DskipTests verify`
- `xvfb-run mvn -Djava.awt.headless=true -Dtestfx.robot=glass -Dtestfx.headless=true -Dprism.order=sw --batch-mode --update-snapshots verify`
- `mvn --batch-mode --update-snapshots verify`
- Hızlı geri bildirim için: `mvn -pl pdfsam-ui-components -am -Dtest=SelectionTableTest,MultipleSelectionPaneTest,ReverseColumnTest,TaskParametersBuilderSingleSelectionPaneTest test` (tahmini komut). Not: `SelectionTableTest` sınıf düzeyinde `@Tag("NoHeadless")` olduğu için bu testler CI'da (`env.CI=true`, pom.xml:52) atlanır; yerelde xvfb ile koşar.

## Risks and open questions

- TestFX robot etkileşimleri kırılgan olabilir; duplicate testleri menü gezinmesi yerine doğrudan event yayınlayarak bu riski azaltır.
- `onDuplicate` UP/DOWN dalları boş seçimde `NoSuchElementException` fırlatır (SelectionTable.java:564, 569); testler önce seçim yapar, bu davranış bilinçli olarak değiştirilmez.
- `dropFiles` refactor'u paylaşılan bir modülde (`pdfsam-ui-components`) yapılıyor; gövde aynen taşınacağı için davranış riski düşük, ancak `SelectionTable`'ı kullanan tüm araç modüllerinin derlemesi doğrulanmalı (yukarıdaki tam `verify` bunu kapsar).