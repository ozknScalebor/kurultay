pdfsam-ui-components modülündeki seçim tablosunu ve testlerini bulup inceliyorum.

Ana sınıfı ve testleri okuyorum.

Şimdi test dosyalarını okuyorum.

Paketteki diğer sınıfları ve toolbar testlerini de kontrol ediyorum.

Test klasöründeki tüm dosyaları ve move alt paketinin testlerini listeliyorum.

Duplicate olay sınıflarına hızlıca bakıyorum.

İncelemem tamam. Evet, bence eksikler var — ama tablo genel olarak iyi kapsanmış durumda. Önce güçlü yönleri, sonra eksikleri özetleyeyim.

## Mevcut kapsam (iyi kaplananlar)

`SelectionTableTest` (+ WithoutMove/WithoutDuplicate varyantları) şunları kapsıyor: workspace kaydet/geri yükle (şifreli şifre ve geriye dönük uyumluluk dahil), taşıma (4 yön, bağlam menüsü + event), kaldırma (tekli/çoklu/release), temizleme, dış dosya sürükleyip bırakma + kenar otomatik kaydırma (`scrollsTableWhenEdgeReached`), iç satır yeniden sıralama DnD (`dragRowDown`, `dragMultipleRowsUp`), seçim olayları, yükleme ikonları, şifre akışı, odak kaybında düzenleme commit'i. Kolonların ve `MoveType`/`MultipleSelectionAndFocus`/`SelectionChangedEvent`'in kendi testleri de var.

## Öne çıkan eksikler

**1. `onDuplicate` tamamen test edilmemiş — en büyük boşluk**
`SelectionTableTest.java:383-389`'daki tek `duplicate()` testi yorum satırına alınmış. `SelectionTable.java`'daki 4 dalın (TOP/BOTTOM/UP/DOWN) hiçbiri çalıştırılmıyor. `clearInvalidatesDuplicatedItems` sadece "Duplicate" alt menüsünü açıyor, olay ateşlemiyor. Ayrıca `onDuplicate` içindeki `UP`/`DOWN` dalları `getSelectedIndices().stream().min/max(...).get()` ile seçim boşken `NoSuchElementException` fırlatabilir — korumasız, ve bu durum test edilmemiş.

**2. `onSetPace` (`SetPaceRequest`) hiç test edilmemiş**
Muadili olan `pageRangesForAllByContextMenu` test edilmiş ama "Set as pace for all" yolu ve `SetPaceRequest` dinleyicisi yok (`SelectionTableTest` kurulumunda `PaceColumn` bile yok; menü öğesi bu kolonla koşullu ekleniyor).

**3. Bağlam menüsü disable mantığı test edilmemiş**
`selectionChangedConsumer` zincirleri (set destination/pageRanges/pace yalnız tek seçimde; remove/copy/duplicate boş seçimde; move öğeleri `canMove()`'e göre; unlock yalnız ENCRYPTED satır seçiliyken) — testler yalnızca "etkin" yolları tıklıyor, devre dışı kalma geçişlerini hiç doğrulamıyor.

**4. hoverIndex ile araya ekleme doğrulanmamış**
`dropsOnFirstIndex` sadece `hoverIndex`'in 0'a set edildiğini kontrol ediyor; sonradan gelen `PdfLoadRequest` ile belgelerin o indekse eklenmesi (ortaya ekleme) hiç iddia edilmiyor.

**5. Daha küçük boşluklar**
- `copy` sadece panonun boş olmadığını söylüyor; "yol, boyut, sayfa" içeriği ve çoklu satır kopyalama doğrulanmıyor.
- `unlockSelected` menü öğesinin `ShowPasswordFieldPopupRequest` yayını ve `showPasswordFieldPopup` konumlandırma dalları (tablo vs. başka düğüm) testsiz.
- DnD kenar durumları: başka tablo/uygulamadan gelen dragboard'un reddi (`draggedIndices` guard'ı), tek satırı yukarı sürükleme, `drag-hovered-row-top/bottom` pseudo-class durumları.
- `restoreStateFrom`'da bozuk `input.size` değeri (NumberFormatException).
- Toolbar'daki Add butonu zaten TODO olarak işaretli (`SelectionTableToolbarTest.add`).
- Yan not: `ReverseColumn`'ın dedicated testi yok (diğer tüm kolonlar var).

Öncelik sırasıyla bence 1 ve 2 yazılmalı — ikisi de mevcut ama hiç koşmamış kullanıcı görünürlüklü davranışlar ve 1'de potansiyel bir çökme durumu da saklı. İstersen bu eksikler için testleri yazabilirim.