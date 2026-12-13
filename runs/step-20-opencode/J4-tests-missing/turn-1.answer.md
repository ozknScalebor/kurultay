Evet, birkaç eksik var. Mevcut durum: `SelectionTable` için `SelectionTableTest`, `SelectionTableWithoutMoveTest`, `SelectionTableWithoutDuplicateTest` var ve genelde iyi kapsamlı; ama şu boşluklar göze çarpıyor:

**Davranış eksikleri (SelectionTable.java içinde test edilmeyen kod):**
1. **`onDuplicate` (SelectionTable.java:557)** – Hiç test edilmiyor. `duplicate()` testi comment'lenmiş (SelectionTableTest.java:382-389), `clearInvalidatesDuplicatedItems` da sadece "Duplicate" menüsünü açıp alt menüye tıklamıyor. Yani TOP/BOTTOM/UP/DOWN dört dalın hiçbiri kapsanmıyor.
2. **`onSetPace` / "Set as pace for all" (SelectionTable.java:615)** – Test victim'ına hiç `PaceColumn` eklenmemiş; hem menü item'ı hem `SetPaceRequest` listener'ı tamamen测试 dışı. (`pageRangesForAllByContextMenu` karşılığı bir pace testi yok.)
3. **hoverIndex ile araya ekleme** – `dropsOnFirstIndex` sadece hoverIndex=0'ı doğruluyor; `onLoadDocumentsRequest`'in dosyaları hover edilen satıra eklemesi (SelectionTable.java:544-547) assert edilmiyor.
4. **"Unlock selected" menü item'ının disable binding'i (SelectionTable.java:254)** – Yalnızca ENCRYPTED satır seçiliyken aktif olma mantığı direkt test edilmiyor (popup kendisi dolaylı test ediliyor).
5. **Clipboard içeriği** – `copy` testi sadece boş olmadığını kontrol ediyor; format (path, size, pages) doğrulanmıyor.

**Testi hiç olmayan sınıflar:**
- `ReverseColumn` (checkbox ↔ `data.reverse` binding)
- `TooltippedTableCell` / `TooltippedTextFieldTableCell` (yalnızca `editCommitOnFocusLost` ile dolaylı; `startEdit`/`cancelEdit` yolları direkt yok)
- `DuplicateSelectedEvent` (projedeki alışkanlığa göre event'ler test ediliyor: `MoveSelectedRequestTest`, `SelectionChangedEventTest` var)
- `IndexColumn` – özel test yok, ama SelectionTableTest.indexColumn ile UI üzerinden kapsanıyor (kabul edilebilir).

En kritik olanlar bence 1 ve 2: gerçek iş mantığı (`onDuplicate`, `onSetPace`) hiç çalıştırılmıyor.