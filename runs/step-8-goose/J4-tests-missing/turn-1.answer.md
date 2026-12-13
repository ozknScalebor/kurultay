Pakette hem main hem test tarafını listeledim. Şimdi asıl sınıf `SelectionTable.java` ile ana test dosyası `SelectionTableTest.java`'yı okuyup davranış–test eşleşmesine bakacağım.

Ana sınıf ve ana testi okudum. Şimdi kalan bileşenleri (toolbar, pane, sütunlar, duplicate/move olayları) ve onların testlerini de topluca okuyayım.

Git geçmişi release checkout olduğu için pek bilgi vermiyor; yine de kod okumasından net bir tablo çıktı. Son bir kontrol: `SetPaceRequest` ve `DuplicateSelectedEvent` test tarafında hiç kullanılıyor mu diye arayayım.

Kod okumasını tamamladım. Modülün `selection.multiple` paketini (tabloların asıl yaşadığı yer) main + test tarafıyla karşılaştırdım. Genel izlenim: kapsam fena değil (TestFX tabanlı, varyant testler de var: `WithoutDuplicate` / `WithoutMove` / `WithoutMove` toolbar). Ama evet, **bazı eksikler var ve birkaçı ciddi**. İşte tespitlerim:

## Net ve önemli eksikler

**1. Duplicate (kopyalama) özelliği tamamen test edilmemiş — en büyük boşluk**
- `SelectionTableTest` içindeki tek `duplicate()` testi **yorum satırına alınmış** (/* ... */).
- `onDuplicate(DuplicateSelectedEvent)` içindeki 4 dal (`TOP`, `BOTTOM`, `UP`, `DOWN`) tablo seviyesinde hiç test edilmemiş. `DuplicateSelectedEvent` ve `DuplicateType` hiçbir testte geçmiyor.
- `SelectionTableWithoutDuplicateTest` sadece menünün *yok olduğunu* doğruluyor; `canDuplicate=true` senaryosundaki davranış (öğe çoğaltma + `descriptor.retain()` referans sayacı + seçim korunması) görünmez. Burada bir regression ya da referans sızıntısı testlere takılmadan geçer.

**2. `onSetPace` hiç test edilmemiş**
- Test kaynaklarında `SetPaceRequest` **hiç geçmiyor**. `SetPageRangesRequest` için "Set as range for all" testi var ama pace kardeşi için equivalent test yok. `PaceColumnTest` sütunu test ediyor, tablo dinleyicisini değil.

**3. Bağlam menüsü (context menu) öğelerinin enable/disable mantıği doğrulanmamış**
- `selectionChangedConsumer` zinciri menü öğelerini tekli/çoklu/boş seçime göre disable ediyor ("Set destination" tekli seçim, copy/info/open, move öğeleri `canMove(MoveType...)`). Hiçbir test bu durumları assert etmiyor; sadece toolbar'daki butonlar için benzer test var (`enableByFiringSelectionChange`).
- **"Unlock selected"** menü öğesinin disable binding'i (yalnızca `ENCRYPTED` satır seçiliyken aktif) hiç test edilmemiş — mevcut şifre testleri loading kolonundaki kilit ikonuna tıklıyor, menü yolunu değil.

**4. Toolbar'daki `AddButton` boş**
- `SelectionTableToolbarTest.add()` testinin gövdesi sadece `// TODO don't know how to test file choosers`. Yani "Add" butonu ve **"PDF list from text/csv file"** (`loadList` → `PdfFilesListLoadRequest`) menüsü hiç test edilmedi. `clear` / `clearAllSettings` / `remove` / `moveUp` / `moveDown` kapsanmış; add kapsanmamış.

**5. `MultipleSelectionPane` neredeyse test edilmemiş**
- Tek test var: `totalIsUpdated`. `showTotalPagesLabel()`'ın kaydettiği 4 listener'dan sadece `PdfLoadRequest` yolu dolaylı test ediliyor; **duplicate / clear / remove sonrası toplam güncellemesi test edilmiyor** (ki duplicate listener'ının eklenme sebebi bu). `saveStateTo`/`restoreStateFrom` delegation'ı ve `columns.length > 0` `requireArg` kontrolü de yok.

## Orta önemde eksikler

**6. `SelectionTableRowData.calculateSelectedPages` uç durumları** — mevcut testler iyi (boş, "0", "2-5,10,13-", geçersiz string) ama şunlar yok:
- Aralığın tamamen sayfa sayısını aşması (`"20-25"` @ 15 sayfa → satır `range.getStart() > nPages` → 0)
- Kısmen aşan uç (`"10-"` @ 15 sayfa → `Math.min` dalı)
- Çakışan aralıklar (`"1-10,5-8"` çift sayım davranışı bilinçli mi?)
- Ters aralık (`"5-2"`)

**7. Hücre sınıflarının doğrudan testi yok**
- `TooltippedTextFieldTableCell`: `editCommitOnFocusLost` dolaylı kapsıyor ama `startEdit`/`cancelEdit`/boş `updateItem`/tooltip temizleme doğrudan test edilmemiş (JDK-8089514 workaround'ları kırılgan kod).
- `IndexColumn` ve `ReverseColumn`'ın dedicated testi yok (index dolaylı test ediliyor; `ReverseColumn` hiç yok — checkbox cell factory dahil).

**8. Sürükle-bırak uç durumları** — `dragRowDown`, `dragMultipleRowsUp`, `dropsOnFirstIndex`, autoscroll kapsanmış; ama:
- Aynı satıra bırakma, **başka tablodan gelen drag'in yok sayılması** (`draggedIndices`'in `fromThisTable` koruması — javadoc'ta vurgulanmış ama testi yok), hover ortasında ekleme (`hoverIndex` 0 ve son hariç), üst/alt pseudo-class durumları test edilmemiş.

**9. `restoreStateFrom`'da `input.size` ile gerçek kayıt sayısının tutmadığı senaryo** (size=5, `input.3+` eksik → `ofNullable().ifPresent()` dalı) yok.

## Örtük bir konu: `@Tag("NoHeadless")`

`SelectionTableTest`'teki testlerin yarısına (`removeByContextMenu`, tüm `move*ByContextMenu`, `copy`, `pageRangesForAllByContextMenu`, `setDestination`, `open*`, `info`, tüm drag/drop testleri...) `@Tag("NoHeadless")` etiketi var. Headless CI'da bunlar **koşmaz**, yani fiilen CI kapsamı yukarıdakilerin de altında. Eksik sayısını değerlendirirken bunu hesaba katmak lazım.

## Öncelik sıram olsaydı

1. Duplicate: yorumdan çıkarıp 4 `DuplicateType` için çalışır hale getirmek + `onDuplicate`'i doğrudan event broadcast'le test etmek
2. `onSetPace` ve `SetPaceRequest` testi
3. Context menu item durum testleri (özellikle Unlock selected binding'i)
4. `MultipleSelectionPane` total listener'ları (duplicate/clear/remove)
5. `calculateSelectedPages` uç durumları

İstersen bu eksiklerden bir kısmı için somut test taslakları da yazabilirim — özellikle duplicate ve pace olanları tablo seviyesinde event broadcast ile TestFX'e bağımlı olmadan test etmek mümkün.