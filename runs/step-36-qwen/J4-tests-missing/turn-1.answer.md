Önce ilgili sınıfları ve mevcut testleri bulayım.

Şimdi mevcut testleri okuyayım.

Şimdi ilgili yardımcı sınıfların (DuplicateType, MoveType) testlerini ve son değişiklikleri kontrol edeyim.

Son bir kontrol: `fallbackRequest` testinin kullandığı `HitTestListener` davranışına bakayım.

Evet, bence birkaç kayda değer boşluk var. `SelectionTable.java` (768 satır) ile üç test sınıfını (`SelectionTableTest`, `SelectionTableWithoutMoveTest`, `SelectionTableWithoutDuplicateTest`) satır satır karşılaştırdım. Özet:

## İyi kapsananlar
Seçim olayları (tek/çoklu/temizle), workspace kaydet-geri yükle (şifreli şifre ve geriye dönük uyumluluk dahil), clear, remove (tek/çoklu/reference release), move (4 yön + `MoveType`'ın kendi unit testleri), panoya kopyalama, set destination, "set as range for all", aç/klasör aç/özellikler, satır sürükle-bırak ile yeniden sıralama (aşağı, çoklu yukarı, sürüklenen satırların karartılması), kenara sürükleyince otomatik kaydırma ve menülerin konfigürasyona göre varlık/yokluğu (`WithoutMove`/`WithoutDuplicate`). Sütunların da kendi testleri var.

## Boşluklar (önem sırasına göre)

1. **Duplicate (çoğalt) davranışı hiç test edilmemiş** — En büyük boşluk bu. `SelectionTableTest` içindeki tek duplicate testi yorum satırına alınmış; `onDuplicate`'in 4 pozisyon mantığı (TOP/BOTTOM/UP/DOWN), `.reversed()` + `addFirst/addLast` ile çoklu seçimde sıranın korunması ve `DuplicateType` enum'ı için hiç test yok. Kıyasla: `MoveType`'ın üç ayrı test sınıfı var, duplicate'ın sıfır. `SelectionTableRowData.duplicate()` satır düzeyinde testli ama tablodaki **yerleştirme** mantığı testlenmemiş; `clearInvalidatesDuplicatedItems` dolaylı temas ediyor ama pozisyonları doğrulamıyor. En çok bug barındırabilecek kod yolu bu.

2. **hoverIndex ile araya ekleme** — `dropsOnFirstIndex` sadece hover indeksinin 0 olduğunu doğruluyor; sonrasında gelen `PdfLoadRequest` ile öğelerin gerçekten o indekse eklendiği ve `hoverIndex`'in sınır dışı değerlerinin (`< 0`, `> itemsCount`) klamplendiği testlenmemiş.

3. **`onSetPace` testlenmemiş** — `SetPageRangesRequest` için test var, `SetPaceRequest` için hiç yok (asimetri var).

4. **Dosya bırakma yayınları** — Tabloya dosya bırakıldığında `FilesDroppedEvent` yayınlandığı ve `placeHolder`'ın drag entered/exited ile enable/disable olduğu doğrulanmıyor.

5. **"Unlock selected" menü öğesi** — Yalnızca encrypted satır seçiliyken aktif olma binding'i, `ShowPasswordFieldPopupRequest` yayını ve `showPasswordFieldPopup`'ın sahne/pencere yokken güvenli no-op olması testlenmemiş.

6. **Yabancı sürüklemenin reddi** — Başka tablo/uygulama örneğinden gelen satır sürüklemesinin bu tabloya uygulanmaması güvencesi (`draggedIndices` guard'ı, javadoc'ta açıkça belirtilmiş) testlenmemiş.

7. **Menü öğelerinin disable durumları** — Testler eylemleri tetikliyor ama selection consumer'ların disable geçişlerini (örn. "Set destination" yalnız tek seçimde aktif, "Remove" clear-selection'da pasif) hiçbir test doğrulamıyor.

8. Minor: `onMoveSelected`'ın `SelectionAndFocus.NULL` (no-op) dalı tablo tarafında, `restoreStateFrom`'da `size` ile gerçek öğe sayısının uyuşmadığı senaryo ve items sayısına göre güncellenen accessible text testlenmemiş.

## Bonus: muhtemelen bozuk bir test
`fallbackRequest` testi listener'ı ekler **eklemez** `assertTrue(listener.isHit())` çağırıyor; `HitTestListener.hit` `false` ile başlıyor ve yalnız `onEvent` içinde `true` oluyor, o testte hiç event yayınlanmadığı için bu assertion fail etmeli. Test ya sürekli fail ediyor ya da bir şeyi yanlış doğruluyor — ayrıca bakılmalı.

**Öneri:** Öncelik 1–3'te. Duplicate ve pace handler'ları TestFX'e gerek duymadan FX thread'inde event broadcast ile test edilebilir; hover-index eklemesi mevcut `dropsOnFirstIndex` altyapısının (MockFileExplorer) üzerine küçük bir ek ile kapanabilir. Not: Bu ortamda Maven build çalıştırılamadığı için analiz tamamen kod okumasına dayalı.