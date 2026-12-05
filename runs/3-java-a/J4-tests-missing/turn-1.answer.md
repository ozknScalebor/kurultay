## Kısa cevap: Evet, birkaç somut eksik var

Önce dürüst bir tespit: Mevcut kapsam oldukça iyi. `SelectionTableTest`'te workspace kaydet/geri yükle dengesi (`onSaveWorkspace*` + `restoreStateFrom*` kombinasyonları, şifreli belgeler için 4 varyant, `restoreStateFromPwdBackwardCompatible` ile geriye dönük uyumluluk) mimari notlardaki "saveStateTo/restoreStateFrom simetrisi" değişmezi için sağlam bir sigorta. `SelectionTableRowDataTest` de parse mantığını iyi kapsıyor: `"2-5,10,13-"` → 8 sayfa, geçersiz `"Chuck Norris"` → 0.

Ama gördüğüm eksikler şunlar:

### 1. Duplicate'ın pozitif senaryosu tablo seviyesinde yok (en somut boşluk)
- `pdfsam-ui-components/src/test/java/org/pdfsam/ui/components/selection/multiple/SelectionTableWithoutDuplicateTest.java` → `duplicateIsMissing()` yalnızca menü öğesinin **olmadığını** doğruluyor.
- `SelectionTableRowDataTest.duplicate()` model düzeyini test ediyor (`retain()`, pace/reverse/pageSelection kopyası).
- Ama `allowDuplicate=true` iken "Duplicate" menüsüne tıklandığında yeni satırın eklendiğini ve özelliklerin aktarıldığını doğrulayan uçtan uca TestFX testi görünmüyor. Yani menü→tablo entegrasyonu hiçbir yerde kapanmıyor.

### 2. "Set destination" sadece varlık testi
`SelectionTableWithoutDuplicateTest` menü öğesinin göründüğünü söylüyor (`assertTrue(robot.lookup(i18n().tr("Set destination")).tryQuery().isPresent())`) ama tıklamıyor. `SelectionTableTest.onEvent(SetDestinationRequest)` handler'ı doğrudan test ediyor; menü tıklaması → olay → sonuç zinciri uçtan uca test edilmemiş.

### 3. Olay tabanlı move yalnızca DOWN yönünde
`SelectionTableTest.moveSelected()` yalnızca `MoveSelectedRequest(MoveType.DOWN)` yayınlayıp 0→1 geçişini doğruluyor. UP/TOP/BOTTOM yalnızca `@Tag("NoHeadless")` robot tıklamalarıyla (`moveUpByContextMenu`, `moveTopByContextMenu`, `moveBottomByContextMenu`) test ediliyor. Bu davranışlar event yoluyla da kapsanabilir ki headless uyumlu olur.

### 4. Sütun sıralama senaryoları tamamen yok
Hiçbir test başlığa tıklayıp sıralama yapıp, sıralı düzende move/drag/seçim indekslerinin doğruluğunu kontrol etmiyor. Sıralama, indeks tabanlı move mantığı için klasik bir regresyon kaynağıdır.

### 5. Sürükleme testleri tek yönlü
`dragRowDown`, `dragMultipleRowsUp`, `draggedRowsAreDimmedUntilDropped` var; ama çoklu satırı **aşağı** sürükleme ve "aynı satıra bırakma" (no-op) durumları yok.

### 6. Kopyalama içeriği doğrulanmıyor
`copy()` yalnızca panonun boş olmadığını iddia ediyor; kopyalanan verinin biçimi/sütunları assert edilmiyor.

### 7. NoHeadless bağımlılığı stratejik risk
Taşıma/sürükleme/menü davranışlarının çoğu gerçek ekran istiyor; CI bunu `xvfb-run` komutuyla (project notes'taki headless profili) çözüyor, ama event-tabanlı eşdeğerlerin artırılması test güvenliğini yükseltir.

**Özet:** Kritik akışların çoğu testli; en değerli eklemeler sırasıyla (1) duplicate pozitif akışı, (2) set-destination uçtan uca zinciri ve (3) sıralama sonrası move/drag senaryoları olurdu.