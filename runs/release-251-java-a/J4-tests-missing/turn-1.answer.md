## Finding

Evet, eksikler var. `pdfsam-ui-components`'taki seçim tablosu (`SelectionTable` ve çevresi) genelde iyi kapsanmış (workspace save/restore, drag&drop sıralama, move/remove/clear, toolbar butonları, kolonların çoğu) ama doğrulanmış somut boşluklar tespit ettim (iddiaların tamamı dosya okuma ve test kaynağı taramasıyla kanıtlandı):

1. **`DuplicateSelectedEvent` → `onDuplicate` tamamen testsiz.** `SelectionTable.java:557-575`'teki TOP/BOTTOM/UP/DOWN dallarını çalıştıran tek test (`duplicate()`) `SelectionTableTest.java:382-389`'da yorum satırında. `clearInvalidatesDuplicatedItems` (satır 372) sadece alt menüyü açıp `ClearToolRequest` yayınladığı için kopyalama olmadan geçiyor.
2. **"Set as pace for all" (`SetPaceRequest`) testsiz.** `SelectionTable.java:201-210` (hasPace menü dalı) ve `onSetPace` (`:614-617`) kapsanmıyor; test tablosunda `PaceColumn` yok ve test kaynaklarında `SetPaceRequest` referansı hiç geçmiyor.
3. **`ReverseColumn` için hiç test yok** (kalıp olarak `PaceColumnTest`/`PageRangesColumnTest` mevcut; hiçbir test tablosuna da eklenmediği için dolaylı kapsam sıfır).
4. **`SelectionTableRowData.calculateSelectedPages` sınır durumları:** `SelectionTableRowData.java:77`'deki `range.getStart() > nPages → 0` dalı ve kısmi çakışma (`Math.min(nPages, end)`) davranışı doğrulanmıyor (15 sayfa ile `"20-30" → 0`, `"13-20" → 3`, `"2-5,20-30" → 4`).
5. **`saveStateTo` satır seçenekleri:** `onSaveWorkspace` (`SelectionTableTest.java:183-191`) yalnızca `input.size` ve dosya yollarını assert ediyor; `SelectionTable.java:658-660`'ın yazdığı `input.range.i` / `input.step.i` / `input.reverse.i` anahtarları hiçbir testte yok (restore tarafı `restoreStateFrom` ile kaplı).
6. **`onLoadDocumentsRequest`'te hoverIndex ile araya ekleme** (`SelectionTable.java:542-548`) test edilmedi; `itemsAdded` sadece sayı ve yeniden yayını kontrol ediyor.
7. **Toolbar `AddButton` akışları:** `SelectionTableToolbarTest.add()` boş TODO (`:97-100`); statik `Choosers.fileChooser` yerel dialog açtığı için `loadDocuments`/`loadList` test edilemiyor.

Kalite sorunları: `logEventOnclickOn` (`SelectionTableTest.java:643-652`) `iconsAreShown` ile birebir aynı gövdede mükerrer; `fallbackRequest` (`:131-141`) dinleyici ekledikten sonra hiçbir etkileşim yapmadan `isHit()` assert ediyor — yalnızca tesadüfi olay teslimiyle geçebilecek, anlamsız bir test (gerçek davranış olan yükleme sonrası fallback `SetDestinationRequest` yayını, `SelectionTable.java:552`, fiilen kapsanmıyor).

## Goal

Seçim tablosunun ölçülebilir tüm davranışlarının (kopyalama, pace-for-all, save anahtarları, selectedPages sınır durumları, hover konumuna ekleme) testle kanıtlanması; mükerrer/boş testlerin ayıklanması. Üretim kodu değişikliği gerekmiyor.

## Steps

1. `SelectionTableTest.java` — yorumsuz `duplicate()`'ı, `eventStudio().broadcast(new DuplicateSelectedEvent(DuplicateType.UP/DOWN/TOP/BOTTOM), MODULE)` yayınlayan dört testle değiştir: somut sıra doğrulaması (ör. UP'ta `["temp.pdf","temp.pdf","temp3.pdf",…]`), kopyanın `pageSelection/pace/reverse` taşıması ve tek bir uçtan uca bağlam menüsü testi.
2. Pace: test tablosunun kolonlarına `PaceColumn` ekleyip "Set as pace for all" menü akışını ve doğrudan `SetPaceRequest` yayınıyla `onSetPace`'i test et.
3. Yeni `ReverseColumnTest.java` (`PageRangesColumnTest` kalıbında): observable value satırın `reverse` özelliğine bağlı, başlık çevrilmiş.
4. `SelectionTableRowDataTest.java` — `selectedPagesOutOfRange`, `selectedPagesPartialOverlap`, `selectedPagesMixed` testleri.
5. `onSaveWorkspace` — satırlara değer set edip `victiminput.range.0` / `victiminput.step.0` / `victiminput.reverse.0` anahtarlarını assert et.
6. `SelectionTableTest` — FX thread'inde `getHoverIndex().set(1)` + tek dosyalık `PdfLoadRequest` yayınıyla yeni dosyanın indeks 1'e eklendiğini doğrula.
7. Temizlik: mükerrer `logEventOnclickOn`'u sil; `fallbackRequest`'i anlamlı hale getir (MODULE'e `PdfLoadRequest` yayınlayıp fallback `SetDestinationRequest`'i doğrula) veya kaldır.
8. İsteğe bağlı: `MultipleSelectionPaneTest` — Duplicate/Remove/Clear sonrası toplam sayfa etiketinin güncellenmesi (`MultipleSelectionPane.java:75-82`).

Yeni dosyalara AGPLv3 başlığı; JUnit5 + TestFX + `ClearEventStudioExtension` + `HitTestListener` üslubu korunacak.

## Checks

- `xvfb-run mvn -Djava.awt.headless=true -Dtestfx.robot=glass -Dtestfx.headless=true -Dprism.order=sw -pl pdfsam-ui-components --batch-mode verify` (NoHeadless grubu yalnızca CI profilinde dışlanıyor, kök `pom.xml:52`).
- Ardından tam doğrulama: `xvfb-run mvn ... verify` + `mvn --batch-mode --update-snapshots verify`.
- Adım 7'de eski `fallbackRequest`'in yerel koşuda gerçekten geçip geçmediği gözlemlenecek (geçişi ancak tesadüfi olay teslimine dayanıyor).

## Risks and open questions

- Bağlam menüsü kopyalama testi TestFX alt menü gezinmesine duyarlı (mevcut testin yoruma alınmasının muhtemel nedeni); asıl kapsam doğrudan olay yayınıyla sağlanmalı, tek menü testiyle sınırlı tutulmalı.
- Toolbar `AddButton` akışları statik `Choosers` yüzünden test edilemez; testlenebilmesi üretim kodunda chooser supplier enjeksiyonu gerektirir — bu davranış değişikliği bu planın kapsamı dışında, ayrı karar.
- Xvfb altında snapshot/clipboard kullanan mevcut testler hassas; yeni testler bu kalıbı izleyerek ek risk taşımamalı.