pdfsam-ui-components modülünde seçim tablosunu ve testlerini bulup inceleyeceğim.

Seçim tablosunun ana sınıfını ve mevcut testlerini okuyacağım.

Ana sınıfın kalan kısmını ve diğer test dosyalarını okuyorum.

Şimdi diğer varyant testlerini (WithoutMove, WithoutDuplicate) ve toolbar testlerini inceliyorum.

Kapsam değerlendirmesi için birkaç noktayı daha doğrulayayım: duplicate/pace olaylarının başka yerde test edilip edilmediğine ve testlerin eventStudio binding'ine bakayım.

Evet, birkaç belirgin eksik var. `SelectionTable` (~768 satır) ve test üçlüsünü (`SelectionTableTest`, `SelectionTableWithoutMoveTest`, `SelectionTableWithoutDuplicateTest`) karşılaştırdım; mevcut kapsama göre en önemli boşluklar:

## Önemli eksikler

**1. Duplicate (çoğaltma) neredeyse hiç test edilmemiş**
- `onDuplicate` içindeki 4 dal (TOP/BOTTOM/UP/DOWN) için test yok; asıl `duplicate` testi `SelectionTableTest` içinde **yorum satırına alınmış** (~417. satır).
- `DuplicateSelectedEvent` / `DuplicateType` için repo genelinde hiçbir test yok (grep ile doğruladım). `clearInvalidatesDuplicatedItems` sadece menüyü açıp clear yayınlıyor, çoğaltma sonucunu doğrulamıyor.

**2. Pace akışı tablo düzeyinde hiç kapsanmamış**
- Hiçbir `SelectionTable` testi `PaceColumn` ile kurulmuyor; bu yüzden `initTopSectionContextMenu` içindeki `hasPace` dalı ("Set as pace for all" menü öğesi) ve `onSetPace` dinleyicisi hiç çalıştırılmıyor. `PaceColumnTest` yalnız kolonun kendisini test ediyor. Üretimde `AlternateMixSelectionPane` bu kolonu kullanıyor ama tablonun pace olayını işlediği yol testsiz.

**3. `hoverIndex` bayatlaması — test olsaydı yakalanacak bir kusur**
- `hoverIndex` yalnızca satır drag-over'da set ediliyor (`SelectionTable.java:397`) ve `onLoadDocumentsRequest`'te ekleme konumu olarak kullanılıyor (`:542-544`), ama sürükleme bitince **-1'e sıfırlanmıyor**. Senaryo: satırları yeniden sırala → "Add" ile dosya ekle → dosyalar sona değil, bayat index'e eklenir. `dropsOnFirstIndex` sadece `hoverIndex=0`'ı doğruluyor; ayrıca "PdfLoadRequest dosyalarını hoverIndex'e araya ekleme" davranışının kendisi de test edilmemiş.

**4. Menü öğelerinin enable/disable mantığı doğrudan doğrulanmamış**
- `selectionChangedConsumer` zinciri (tek seçimde "Set destination" aktif, seçim boşalınca Remove/Copy pasif, ilk satırda "Move Up" pasif gibi) yalnız dolaylı test ediliyor. Özellikle "Unlock selected" öğesinin `ENCRYPTED` olmayan seçimde disable eden binding'i hiçbir testte yok.

**5. Sürükle-bırak kenar durumları**
- Tek satırı yukarı sürükleme, en alta bırakma, odak (focus) korunması ve `draggedIndices` guard'ı (başka tablo/uygulama örneğinden gelen MIME içeriğinin yok sayılması — bilinçli bir güvenlik önlemi) testsiz. `drag-hovered-row-top/bottom` pseudo-class'ları ve drag view etiketi ("1 file selected" / "{0} files selected") da doğrulanmıyor.
- Autoscroll'da yalnız pozitif yönlü senaryo var; `stopAutoScrollIfNeeded` (DRAG_EXITED/DROPPED/DONE) kapsanmamış.

## Daha küçük notlar

- **Kısayollar:** 13+ accelerator tanımlı (DELETE, CTRL+R, CTRL+P, ALT+HOME/END, CTRL+U, CTRL+C vb.) ama hiçbiri tetiklenip doğrulanmıyor; menü tıklaması handler'ı paylaşsa da kısayol tanımının kendisi (yanlış tuş/çakışma) test dışı.
- **`copySelectedToClipboard` içeriği:** test yalnız panonun boş olmadığını kontrol ediyor; "path, size, pages" formatını doğrulamıyor.
- **`onMoveSelected` çoklu satır:** tablo düzeyinde tek satır DOWN test edilmiş; çoklu seçimde seçimin korunması yok (`MoveTypeTest` birim olarak var).
- **Sıralama etkileşimi:** sütun sıralaması aktifken öğe ekleme/taşıma (`getSortOrder().clear()` + `sort()` çağrıları) senaryosu test edilmemiş.
- **Kalite:** `iconsAreShown` ile `logEventOnclickOn` neredeyse birebir aynı — kapsam kazandırmıyor, birleştirilebilir.
- `restoreStateFrom`'da sayısal olmayan `input.size` → `NumberFormatException`; sağlamlık testi yok.

Özetle: temiz yollar (workspace save/restore, remove, move, temel DnD, şifre akışı) iyi kapsanmış; **duplicate, pace ve DnD'nin kenar durumları** en büyük boşluklar. İstersen bu eksiklerden bir kısmı için test yazabilirim (örneğin `onDuplicate`'in 4 dalı ve `onSetPace` — bunlar TestFX olmadan, doğrudan olay yayınlayarak eklenebilir).