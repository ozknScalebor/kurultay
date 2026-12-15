Önce pdfsam-ui-components modülünde seçim tablosunun kaynak dosyalarını ve mevcut testleri bulup inceleyeyim.

Seçim tablosunun kaynak dosyaları ve testleri bulundu. Şimdi ana kaynak kodu ve ilgili testleri okuyayım.

Dosyanın kalanını okuyayım.

Şimdi mevcut testleri okuyayım.

Şimdi diğer iki varyant testi okuyayım.

Tablonun destekleyici sınıflarının (DuplicateType, DuplicateSelectedEvent vb.) test kapsamını da kontrol edeyim.

Birkaç noktayı daha doğrulayayım: FilesDroppedEvent, hover index ile araya ekleme ve MultipleSelectionPane kapsamı.

Tablo testlerinin dayandığı `HitTestListener` yardımcısına hızlıca bakayım (bir testin mantığını doğrulamak için).

Analizi tamamladım. Evet, eksikler var — özellikle bir tanesi dikkat çekici. Özet:

## Kapsananlar (iyi durumda)

`SelectionTableTest` (30'a yakın test) + `WithoutMove`/`WithoutDuplicate` varyantları + kolon testleri şu alanları kapsıyor: workspace kaydet/geri yükle (şifreli şifreler, geriye dönük uyumluluk, boş durum), seçim olayları, remove/clear, move (hem bağlam menüsü hem `MoveType` mantığı ayrıca testli), satır taşıma drag&drop, dışarıdan dosya sürükleyip bırakma (otomatik kaydırma, ilk satıra bırakma), loading ikonları, şifre pop-up'ı (kaydetme tercihiyle), klavye odaklı edit-commit.

## Eksikler (önem sırasına göre)

1. **Duplicate akışı fiilen hiç test edilmemiş** — en büyük açık:
   - Gerçek test `SelectionTableTest` içinde **yorum satırına alınmış** (`duplicate()`, satır ~383-389: `Duplicate Up` menüsüne tıklayıp çoğaltmayı doğrulayan test).
   - `onDuplicate(DuplicateSelectedEvent)` metodunun 4 dalı (TOP/UP/DOWN/BOTTOM) testsiz; `DuplicateType` ve `DuplicateSelectedEvent` için hiç test dosyası yok (karşılaştırma: `MoveType` için `MoveTypeTest`, `MoveSelectedRequest` için `MoveSelectedRequestTest` var).
   - `clearInvalidatesDuplicatedItems` (satır ~371) sadece **menü başlığına** tıklıyor; bu alt menüyü açar ama çoğaltma olayını tetiklemez — yani o test asıl iddiasını (çoğaltılan öğelerin geçersiz kılınması) doğrulamıyor, her durumda geçer.
   - Accelerator'lar (Alt+1/2/3/4) ve seçime bağlı disable davranışı da testsiz.

2. **"Set as pace for all" hiç yok**: `onSetPace`, `SetPaceRequest` ve `hasPace` bağlam menüsü dalı test edilmemiş. Üç tablo testi de `PaceColumn` olmadan kurulduğu için o dal hiç çalışmıyor; `PaceColumnTest` yalnızca hücre gösterimini test ediyor. (`pageRangesForAllByContextMenu`'un pace karşılığı yok.)

3. **`FilesDroppedEvent` yayını doğrulanmıyor**: tabloya dış dosya bırakıldığında `onDragDropped` bu olayı yayınlıyor, ama `dropsOnFirstIndex`/`scrollsTableWhenEdgeReached` yalnızca hover index/scroll'u kontrol ediyor — olayın yayınlandığını kimse doğrulamıyor.

4. **Hover index ile araya ekleme**: `onLoadDocumentsRequest`'in `hoverIndex > 0` durumunda belgeleri o noktaya eklemesi test edilmedi; tek iddia `hoverIndex == 0` değerinin kendisi (sonuçlanan öğe sırası değil).

5. **"Unlock selected" menü öğesi**: seçili şifreli öğeler için `ShowPasswordFieldPopupRequest` yayını ve yalnızca ENCRYPTED öğe seçiliyken aktif olan disable binding'i testsiz (mevcut şifre testleri loading-ikonu yolunu kullanıyor).

6. **Küçük eksikler**:
   - `copy()` yalnızca panonun boş olmadığını doğruluyor; "yol, boyut, sayfa" formatı doğrulanmıyor.
   - Yabancı sürükleme kaynağı koruması (`draggedIndices`'in başka tablo/uygulamadan gelen indexleri boş listede çevirmesi) testsiz.
   - Menü öğelerinin disable durumları (çoklu seçimde "Set destination"ın devre dışı kalması vb.) iddia edilmiyor.
   - `showPasswordFieldPopup`'ın sahneye/pencereye bağlı dalları (`scene == null`, owner göstermiyor, `requestingNode != this` ankraj hesabı) testsiz.

Ayrıca ufak bir tekrar notu: `logEventOnclickOn` testi `iconsAreShown` ile neredeyse birebir aynı.

**Öncelik önerim**: Yorumdan çıkarılıp onarılan `duplicate()` testi + `DuplicateType`/`DuplicateSelectedEvent` için `move` paketi testlerine paralel birim testler, ardından pace bağlam menüsü testi (`SelectionTableTest` tablosuna `PaceColumn` ekleyerek) en yüksek getirili iki ekleme olur.

Not: Bu testler `@Tag("NoHeadless")` ile işaretli TestFX UI testleri; hatırlatayım, Maven bu makinede offline derlenemediği için (eksik `soberlemur-parent:1.0.26`) önerileri yalnızca statik incelemeye dayanarak veriyorum — derlemeyi sizin tarafınızda çalıştırmanız gerekir.