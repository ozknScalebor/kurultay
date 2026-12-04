## Finding

Evet, eksikler var. `pdfsam-ui-components` seçim tablosu testleri genel olarak kapsamlı (`SelectionTableTest` 692 satır; workspace save/restore, şifreli pwd, drag&drop, move/remove/clear, unlock popup, kolon testleri, `move/` paketi tamamen testli, toolbar varyantları mevcut) ancak üretim kodunda çalışan şu davranışların hiçbir aktif testi yok:

1. **`SelectionTable.onDuplicate`** (`SelectionTable.java:557-575`): `DuplicateSelectedEvent`'in dört `DuplicateType` varyantı (TOP/UP/DOWN/BOTTOM) için tek test yorum satırına alınmış (`SelectionTableTest.java:382-389`); `clearInvalidatesDuplicatedItems` menüyü açıyor ama eylemi tetiklemiyor. Repo genelinde `DuplicateSelectedEvent`/`DuplicateType` referansı sıfır. Ekleme konumları, çoklu seçimde `reversed()` sıralaması ve kopyaların pageSelection/pace/reverse taşıması doğrulanmıyor.
2. **"Set as pace for all" + `SelectionTable.onSetPace`** (`SelectionTable.java:201-210, 615-617`): hiçbir test victim'ında `PaceColumn` olmadığı için menü item'ı testlerde hiç oluşmuyor; `SetPaceRequest`'i kullanan sıfır test var. Özellik alternate-mix aracı tarafından kullanılıyor (`AlternateMixSelectionPane.java:56`). Ranges için simetrik test (`pageRangesForAllByContextMenu`) var, pace için yok.
3. **`MultipleSelectionPane` toplam-sayfa etiketi** yalnızca PdfLoadRequest yoluyla test ediliyor (`MultipleSelectionPaneTest.totalIsUpdated`); `showTotalPagesLabel`'ın kaydettiği `DuplicateSelectedEvent`/`ClearToolRequest`/`RemoveSelectedEvent` dinleyicileri (`MultipleSelectionPane.java:75-82`) hiç tetiklenmiyor.
4. **hoverIndex'e göre ekleme konumu pinlenmemiş** (`SelectionTable.onLoadDocumentsRequest`, `SelectionTable.java:539-554`): `dropsOnFirstIndex` yalnızca hoverIndex değerini doğruluyor, satırların o indeksle eklendiğini değil. Ayrıca hoverIndex yükleme sonrası sıfırlanmıyor (olası bug; test bunu görünür kılar).
5. **Küçük sınıflar test siz**: `ReverseColumn` (alternate-mix üretimde kullanıyor) ve `IndexColumn`; `TooltippedTableCell`/`TooltippedTextFieldTableCell` (düşük öncelik).

## Goal

Seçim tablosunun test edilmeyen davranışlarını (duplicate varyantları, pace akışı, toplam-etiket güncellemeleri, hover-index ekleme) testlerle pinlemek.

## Steps

1. `SelectionTableTest`'e duplicate testleri ekleyin (yorumdaki testin yerine): `WaitForAsyncUtils.waitForAsyncFx` içinde `eventStudio().broadcast(new DuplicateSelectedEvent(DuplicateType.TOP/UP/DOWN/BOTTOM), MODULE)` ile dört varyantı tetikleyin; tek ve çoklu seçimde sıralama/satır sayısı ile kopyaların pageSelection/pace/reverse değerlerini assert edin. Olayı doğrudan yaymak menü-tıklama kırılganlığını aşar (`moveSelected`/`removeMultiple` ile aynı stil); bir context-menu testi de bırakılabilir.
2. Pace akışı için test ekleyin: `PaceColumn` içeren victim ile küçük bir TestFX sınıfı (örn. `SelectionTableWithPaceTest`, mevcut testlerin sahnesi değişmesin) — bir satırın pace'i set edilip sağ tık → "Set as pace for all" sonrası tüm satırların `pace` özelliğinin eşitlendiğini assert edin (ranges testinin aynası).
3. `MultipleSelectionPaneTest`'i genişletin: duplicate/remove/clear olayları sonrası `#total-label` metninin güncellendiğini doğrulayın.
4. hover-index ekleme testi: hoverIndex=k iken broadcast edilen `PdfLoadRequest` sonrası satırların indeks k'ye eklendiğini assert edin; ikinci yükleme ile sıfırlanmayan hoverIndex davranışını belgeleyin (fix kararı ayrı alınmalı, fix `onLoadDocumentsRequest`'te yapılır).
5. (Düşük öncelik) `ReverseColumn` ve `IndexColumn` için `PaceColumnTest` kalıbında birim testler.

## Checks

- Derleme: `mvn --batch-mode --update-snapshots -DskipTests verify`
- Testler: `xvfb-run mvn -Djava.awt.headless=true -Dtestfx.robot=glass -Dtestfx.headless=true -Dprism.order=sw --batch-mode --update-snapshots verify`
- Kök `pom.xml:52` `NoHeadless` grubunu surefire'dan dışlıyor: gerçek etkileşim gerektiren yeni TestFX testleri mevcut sınıflar gibi `@Tag("NoHeadless")` almalı; doğrudan olay yayınlayan testler etiketsiz kalıp headless'ta koşabilir.

## Risks and open questions

- Context-menu etkileşimi gerektiren duplicate testleri gerçek ekran ister; olay-direkt-yayın yaklaşımı bunun önüne geçer.
- hoverIndex'in sıfırlanmaması büyük olasılıkla bug; test görevinde yalnızca pinlenmesini öneriyorum.