## Finding

Evet, eksikler var. `pdfsam-ui-components` seçim tablosu paketinde test kapsaması genel olarak güçlü (tablo, toolbar, tüm kolonlar, workspace kayıt/geri yükleme, sürükle-bırak, move mantığı ve `move/` alt paketinin tamamı testli), ancak üç somut boşluk tespit ettim:

1. **`onDuplicate(DuplicateSelectedEvent)` hiç test edilmiyor** (`SelectionTable.java:557-575`). `SelectionTableTest.java:382-389` içindeki `duplicate()` testi bilinçli olarak yorum satırına alınmış (TestFX'te submenu tıklaması kırılgan olduğu için). Dört `DuplicateType` dalının (TOP/BOTTOM/UP/DOWN) hiçbiri doğrulanmıyor: kopyalanan satırın konumu, `SelectionTableRowData.duplicate()` ile pageSelection/pace/reverse değerlerinin kopyalanması ve `sort()` davranışı testsize. Mevcut `clearInvalidatesDuplicatedItems` yalnızca clear sonrası referans bırakmayı kontrol ediyor, çoğaltmanın kendisini değil. `DuplicateType`/`DuplicateSelectedEvent` için ayrı test sınıfı da yok.

2. **`onSetPace(SetPaceRequest)` ve "Set as pace for all" menü yolu hiç test edilmiyor** (`SelectionTable.java:201-210` ve `615-617`). Test kaynak ağacında `SetPaceRequest` için hiçbir referans yok (grep boş döndü). Nedeni: `SelectionTableTest`'teki victim tablo `PaceColumn` içermiyor; bu yüzden `hasPace=false` ve ilgili menü öğesi hiç üretilmiyor. Simetrik olan "Set as range for all" (`onSetPageRanges`) ise test ediliyor (`pageRangesForAllByContextMenu`).

3. **`hoverIndex` tabanlı ekleme noktası test edilmiyor** (`onLoadDocumentsRequest`, `SelectionTable.java:542-544`). Sürükle-bırak sırasında `hoverIndex` set ediliyor ve yeni yüklenen satırların bu indekse eklenmesi sağlanıyor; mevcut drag testleri bunu yan etki olarak kullanıyor ama bu davranışı doğrudan doğrulayan test yok.

Daha küçük gözlem: bağlam menüsü öğelerinin disable durumları (tekli seçim gerektiren destination/range/pace öğeleri, clear selection'da duplicate menüsü, şifreli satırda "Unlock selected") hiçbir testte doğrudan doğrulanmıyor — öncelik olarak ikincil.

## Goal

Seçim tablosunun üç testsize davranışı (duplicate, pace-for-all, hover-index ekleme) test altına alınır; mevcut testler bozulmaz.

## Steps

1. **`SelectionTableTest` — duplicate testlerini geri getir** (yorumlu bloğun `SelectionTableTest.java:382-389` yerine). Kırılgan menü tıklaması yerine olayı doğrudan yayınla: `WaitForAsyncUtils.waitForAsyncFx(..., () -> eventStudio().broadcast(new DuplicateSelectedEvent(DuplicateType.UP), MODULE))` kalıbıyla her dört `DuplicateType` için bir test. Her birinde `fileNames()` helper'ı ile beklenen sırayı doğrula (tek satır seçiliyken UP: kopya seçilinin üstüne, BOTTOM: sona; çoklu seçimde `reversed()` sıralama korunmalı) ve kopya satırda `pageSelection`/`pace`/`reverse` değerlerinin kaynaktan kopyalandığını denetle.
2. **`SelectionTableTest` — pace-for-all testi ekle.** `@Start`'ta victim kolonlarına `new PaceColumn()` ekle. Bir satırın `pace` değerini set edip sağ tık → `i18n().tr("Set as pace for all")` tıkla; tüm satırların `pace.get()` değerinin aynı olduğunu doğrula (`pageRangesForAllByContextMenu` kalıbıyla paralel). Bu aynı zamanda `initTopSectionContextMenu`'un `hasPace` dalını da ilk kez kapsar.
3. **`SelectionTableTest` — hover indeksine ekleme testi ekle.** `victim.getHoverIndex().set(1)` yapıp tek descriptor'lu bir `PdfLoadRequest` yayınla; yeni satırın index 1'e eklendiğini `fileNames()` sırasıyla doğrula. Sınır kontrollerini de kapsa: `hoverIndex` tablo boyutundan büyükse satırın sona eklendiğini doğrula.
4. **Ölü kod temizliği:** adım 1 ile birlikte `SelectionTableTest.java:382-389`'daki yorumlanmış test bloğu silinir (yerini gerçek testler alır). Başka arta kalan yok: `DuplicateSelectedEvent`/`DuplicateType` yeni testlerce kullanılıyor, `ClearEventStudioExtension` zaten MODULE istasyonunu temizliyor.

## Checks

- Yeni testler: `SelectionTableTest` içinde `duplicateUp/duplicateDown/duplicateTop/duplicateBottom` (beklenen `fileNames()` sıralarıyla), `paceForAllByContextMenu`, `loadInsertsAtHoverIndex` (ve sınır durumu).
- Modülü koştur: `xvfb-run mvn -Djava.awt.headless=true -Dtestfx.robot=glass -Dtestfx.headless=true -Dprism.order=sw --batch-mode --update-snapshots -pl pdfsam-ui-components -am verify` (testler `@Tag("NoHeadless")` kalıbını ve `ClearEventStudioExtension` + `ApplicationExtension` yapısını korur).
- Son olarak proje genel doğrulaması: `xvfb-run mvn ... verify && mvn --batch-mode --update-snapshots verify`.

## Risks and open questions

- Adım 2'de `PaceColumn` eklemek mevcut TestFX sorgularını (metin hücresi eşleşmeleri, `editCommitOnFocusLost` gibi tıklama hedefleri) etkileyebilir; çakışma çıkarsa pace testini ayrı bir küçük victim'la (`SelectionTableWithoutDuplicateTest` kalıbında yeni bir test sınıfı) taşımak yedek yol.
- Duplicate testlerinde `sort()` çağrısı tablonun sıralama düzenine bağlı davranabilir; testler `getSortOrder()` boşken (varsayılan) yazılmalı.