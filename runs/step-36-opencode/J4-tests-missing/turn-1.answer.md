Evet, birkaç eksik var. `SelectionTable.java` ile `SelectionTableTest.java` karşılaştırınca gördüklerim:

**Belirgin boşluklar**

1. **Duplicate akışı** — `duplicate` testi yorum satırına alınmış (SelectionTableTest.java:382). `onDuplicate` için TOP/UP/DOWN/BOTTOM eklem konumları ve çoklu satır duplicate'i hiç test edilmiyor; kalan tek test (`clearInvalidatesDuplicatedItems`) sadece referans bırakmayı kontrol ediyor.
2. **"Set as pace for all" / `SetPaceRequest`** — test kaynaklarının hiçbirinde `SetPaceRequest` geçmiyor; menü öğesi ve `onSetPace` dinleyicisi (SelectionTable.java:615) hiç kapsanmamış. Üstelik test kurulan tabloda PaceColumn yok, o menü öğesi hiç oluşmuyor.
3. **"Unlock selected" menü öğesi** — disable binding'i (yalnızca ENCRYPTED satır seçiliyken aktif, SelectionTable.java:254) ve tabloyu `requestingNode` yaparak `ShowPasswordFieldPopupRequest` yayını (SelectionTable.java:251) test edilmiyor; mevcut testler kilit ikonuna tıklayarak açıyor.
4. **FilesDroppedEvent** — dışarıdan dosya bırakıldığında yayınlanan olay (SelectionTable.java:527) ve `hoverIndex` konumuna ekleme davranışı uçtan uca doğrulanmıyor; `dropsOnFirstIndex` sadece hover index 0'ı kontrol ediyor, gerçek bir yükleme yapmıyor.

**Daha küçük eksikler**

5. Klavye kısayolları (DELETE ile silme, CTRL+C kopyalama, CTRL+R range) hiç test edilmemiş — hepsi context menu tıklaması üzerinden.
6. Placeholder'ın drag enter/exit ile enable/disable olması (SelectionTable.java:515-523) ve sürükleme hover pseudo-class'ları (üst/alt yarı, SelectionTable.java:471-484) assert edilmiyor.
7. `onSaveWorkspace` range/step/reverse anahtarlarını yazdığını doğrulamıyor (restore tarafı var, save tarafı yok).
8. `fallbackRequest` testi (SelectionTableTest.java:131) kırılgan: hit, testin kendi adımı değil `start()` içindeki `populate()` yayınından geliyor.
9. `dragRowUp` / `dragMultipleRowsDown` kombinasyonları ve boş alana bırakma (drop to end) senaryoları yok.

En kritik olanlar bence 1 ve 2 — gerçek iş mantığı (ekleme konumu, pace yayını) tamamen kapsanmamış durumda. İstersen bunları tamamlamanın yollarını gösterebilirim.