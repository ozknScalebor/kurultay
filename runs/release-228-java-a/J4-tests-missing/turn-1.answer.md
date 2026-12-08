## Finding

Evet, eksik var. `SelectionTable` (pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/SelectionTable.java, 768 satır) için `SelectionTableTest` kapsamlı görünse de birkaç davranış hiç test edilmiyor ve bir test fiilen bozuk. Güven düzeyi yüksek: sınıfın tamamı ve tüm komşu test dosyaları okundu.

**Bozuk/kör test:**
- `SelectionTableTest.fallbackRequest` (SelectionTableTest.java:131-141): `SetDestinationRequest` dinleyicisi kaydediliyor ama hiçbir olay tetiklenmiyor, ardından `assertTrue(listener.isHit())` geliyor. Tetikleyici (MODULE station'a `PdfLoadRequest` yayını) yok; test koşturulsaydı düşerdi. Sınıf `@Tag("NoHeadless")` (SelectionTableTest.java:96) ve CI'daki `no-headless-failing-tests` profili bu etiketi dışlıyor (pom.xml:46-53) — yani test hiçbir ortamda çalışmıyor; tablonun fallback-destination yayını (SelectionTable.java:551-552) gerçekten kapsanmıyor.

**Hiç kapsanmayan davranışlar:**
1. **`onDuplicate`** (SelectionTable.java:556-575): `DuplicateType.TOP/UP/DOWN/BOTTOM` konumlandırması, çoklu seçimde kopya sırası, kopyaların pageSelection/pace/reverse taşınması. Tek test yorum satırı (SelectionTableTest.java:382-389); `DuplicateSelectedEvent`/`DuplicateType` için test dosyası yok.
2. **hoverIndex'e ekleme** (SelectionTable.java:540-547, 691): `onLoadDocumentsRequest` satırları `hoverIndex`'e göre araya ekliyor; `getHoverIndex()` public ama hiç testte kullanılmıyor.
3. **`onSetPace`** (SelectionTable.java:614-617): `SetPaceRequest` hiçbir testte geçmiyor (`onSetPageRanges` ise `pageRangesForAllByContextMenu` ile kapsanıyor).
4. **Bağlam menüsü enable/disable durumları**: `selectionChangedConsumer` zinciri (SelectionTable.java:187-338, 254-258) — tek/çoklu/boş seçimde ve ENCRYPTED satırda menü öğelerinin disabled durumu hiç doğrulanmıyor (testler yalnızca açık menüleri tıklıyor).
5. **OS dosya sürükle-bırak** (SelectionTable.java:360-363, 515-530): `FilesDroppedEvent` yayını ve placeholder enable/disable test edilmiyor.
6. **`SelectionTableToolbarTest.add()`** boş TODO (SelectionTableToolbarTest.java:97-100): `AddButton.loadDocuments/loadList` (SelectionTableToolbar.java:97-113) gerçek `FileChooser` açtığı için test edilemiyor.

Ek bulgu: `logEventOnclickOn` (SelectionTableTest.java:643-652) `iconsAreShown` ile birebir aynı gövdeli kopya test. Buna karşılık `MoveType`, `SelectionChangedEvent`, sütunlar, `SelectionTableRowData`, toolbar butonları ve `SingleSelectionPane` iyi kapsanmış; eksik yukarıdakilerle sınırlı.

## Goal

`SelectionTable`'ın kopyalama, hover'a göre ekleme, pace-for-all, menü durumu ve dosya-drop davranışları gerçek testlerle kapsansın; hiç çalışmayan `fallbackRequest` düzeltilip fallback-destination davranışı doğrulansın.

## Steps

1. `SelectionTableTest.fallbackRequest` (satır 131-141) düzeltilir: MODULE station'da `PdfLoadRequest` yayınlanıp `SetDestinationRequest` dinleyicisinin `fallback()==true` ile vurulduğu doğrulanır (SelectionTable.java:551-552).
2. `onDuplicate` testleri eklenir: tek/çoklu seçimle `DuplicateSelectedEvent(TOP/UP/DOWN/BOTTOM)` yayınlanır; ekleme konumları, satır sayısı ve kopyanın pageSelection/pace/reverse değerleri doğrulanır (SelectionTable.java:559-573). Yorumlanan `duplicate()` testi canlandırılır.
3. hoverIndex testi: `victim.getHoverIndex().set(1)` + 1 belgeli `PdfLoadRequest` → yeni öğe 1. indekse; hover `-1` iken sona eklenme doğrulanır (SelectionTable.java:544-547).
4. pace-for-all testi: `PaceColumn`'lı victim'da "Set as pace for all" menüsü (veya `SetPaceRequest`) ile tüm satırların `pace`'i doğrulanır (SelectionTable.java:614-617).
5. Menü disable durumu testleri: bağlam menüsü öğeleri metne göre bulunup boş/tek/çoklu seçim ve ENCRYPTED satır durumlarındaki disabled halleri doğrulanır (SelectionTable.java:187-338, 254-258).
6. Dosya drop testi: FX thread'inde kurulan `Dragboard` ile tablonun `onDragDropped` handler'ına `DragEvent` fire edilir; `FilesDroppedEvent`'in doğru `toolBinding` ve dosyalarla yayınlandığı doğrulanır (SelectionTable.java:525-530); `@Tag("NoHeadless")` kalır.
7. Temizlik: `iconsAreShown` kopyası olan `logEventOnclickOn` kaldırılır veya gerçek amacına uygun hale getirilir (SelectionTableTest.java:643-652). `DuplicateSelectedEvent`/`DuplicateType` trivial kayıtlar olduğundan ayrı test dosyası eklenmez.

## Checks

- İlk olarak tek sınıf: `xvfb-run mvn -Djava.awt.headless=true -Dtestfx.robot=glass -Dtestfx.headless=true -Dprism.order=sw --batch-mode -Dtest=SelectionTableTest test -pl pdfsam-ui-components -am`
- Ardından yapılandırılmış doğrulama: `mvn --batch-mode --update-snapshots -DskipTests verify`, sonra `xvfb-run mvn -Djava.awt.headless=true -Dtestfx.robot=glass -Dtestfx.headless=true -Dprism.order=sw --batch-mode --update-snapshots verify && mvn --batch-mode --update-snapshots verify`.

## Risks and open questions

- `SelectionTableTest` `@Tag("NoHeadless")`; pom dışlaması yalnızca `env.CI=true` iken aktif. Yerelde xvfb altında sınıf koşacak ve CONTROL tuşlu/drag&drop mevcut testler glass robot ile başarısız olabilir — değişiklikten bağımsız, önceden var olan durum; çıkarsa raporlanmalı.
- Adım 6 (Dragboard simülasyonu) headless'da kırılgan olabilir; koşmazsa `FilesDroppedEvent` handler seviyesinde doğrulanıp NoHeadless etiketiyle bırakılır.
- Açık soru: `SelectionTableToolbar.add()` TODO'sunu kapatmak, production'da `Choosers` için küçük bir seam (test edilebilir chooser supplier) gerektiriyor; davranış riski taşıdığından bu plana dahil edilmedi, ayrı onaya sunulmalı.