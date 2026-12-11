Evet, `SelectionTable` için test kapsamında eksik görünen alanlar var. Ancak bağlamda `pdfsam-ui-components/src/test` altındaki test sınıflarının tam listesi yer almadığı için, hangi testlerin gerçekten mevcut olduğunu doğrudan doğrulayamıyorum; aşağıdakiler kaynak kodda görülen, test edilmemiş olması muhtemel davranışlardır.

**Öncelikli eksikler:**

1. **`onDuplicate` ve boş seçim** — `SelectionTable.java:551-580` içindeki `UP`/`DOWN` dallarında `getSelectedIndices().stream().min(...).get()` / `max(...).get()` çağrıları var. Seçim boşken bu çağrılar `NoSuchElementException` fırlatır. Test edilmesi gerekenler:
   - Boş seçimde `UP`/`DOWN`: istisna fırlatılmamalı (veya en azından bu davranış bilinçli olarak belgelenmeli).
   - `TOP`/`BOTTOM` kollarının boş seçimde no-op olması.
   - İlk/son satırda `UP`/`DOWN` sınır davranışı.
   - Çoklu seçimde kopyalanan satırların sıralaması ve `sort()` sonrası sıralama ayarlarının korunması.

2. **`onRemoveSelected` indeks kayması** — `SelectionTable.java:589-597` civarında indeksler `Collections.reverseOrder()` ile sondan başa siliniyor. Bu, kasten yazılmış bir savunma mekanizması; bitişik olmayan çoklu indekslerde yanlış satırın silinmediği ve `remove(i).invalidate()` çağrılarının doğru tetiklendiği test edilmeli.

3. **`onClear` kaynak temizleme** — `getItems().forEach(d -> d.descriptor().releaseAll())` çağrısının her satır için tam olarak bir kez yapıldığı Mockito `verify` ile doğrulanmalı; ardından seçim ve tablo öğelerinin temizlendiği kontrol edilmeli.

4. **`onMoveSelected` ve `SelectionAndFocus.NULL`** — Hareketin mümkün olmadığı durumda seçim ve odak korunmalı, `scrollTo` çağrılmamalı. Hareketin mümkün olduğu durumda `selectIndices`/`focus` doğru değerlerle güncellenmeli ve `scrollTo(Math.max(row - 1, 0))` beklenen kaydırmayı yapmalı.

5. **Sürükle-bırak yeniden sıralama** — `SelectionTable.java:401-460` içindeki `onDragDropped` mantığı: satırın üst/alt yarısına bırakma ayrımı (`toDropNewIndex == row.getIndex()` → yukarı, aksi hâlde `+1`), boş satıra bırakmada `dropIndex = getItems().size()`, çoklu sürüklemede `selectRange(dropIndex, dropIndex + toMove.size())` ve odak geri yükleme. Bu indeks matematiği saf bir yardımcı metoda çıkarılıp bağımsız test edilebilir.

6. **Hover pseudo-class ve sürükleme koşulları** — `setOnDragOver` içindeki `activateHoverTopPseudoClass`/`activateHoverBottomPseudoClass`/`clearHoverPseudoClasses` ve `isDraggedOnOtherRow` koşulu; kendi üzerine sürüklemede `TransferMode.MOVE` kabul edilmemesi gibi durumlar.

7. **`dragView` etiketi** — Tekil/çoğul ayrımı (`"1 file selected"` / `"{0} files selected"`).

8. **`onSetPageRanges` ve `onLoad`** — Bu gövdelerin bir kısmı bağlam kesitinde görünmüyor; kapsanıp kapsanmadığı kaynak üzerinden ayrıca kontrol edilmeli.

**Yaklaşım önerisi:** `SelectionAndFocus.move(...)` gibi indeks hesaplamalarını saf yardımcı sınıflara çıkarıp JUnit 5 ile test etmek; `SelectionTable` için ise event yayınlama, seçim/odak senkronizasyonu ve sürükle-bırak davranışını TestFX ile doğrulamak en uygun ayrım olur.

**Bir uyarı:** Bağlamda `@Tag("NoHeadless")` görünüyor. TestFX gerektiren senaryolar headless CI koşusunda atlanıyorsa, bu dallar "eksik" değil "koşuda çalıştırılmıyor" olabilir; ikisi arasındaki farkı ayırmak gerekir.

En somut aday: `onDuplicate` içindeki `.get()` çağrısı — boş seçimde gerçek bir hata riski taşıyor ve testle kolayca yakalanabilir.