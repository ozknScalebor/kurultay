Öncelikle ilgili modülü ve seçim tablosunun kodunu ile mevcut testlerini incelemem gerekiyor. Paralel olarak yapıyı keşfediyorum.

Şimdi ana paketteki tüm dosyaları ve test dosyalarını listeleyip, SelectionTable'ın ana kaynak kodu ile mevcut testlerini okuyacağım.

Ana test dosyasını gördüm. Şimdi diğer ilgili test ve kaynak dosyaları (toolbar, pane, rowdata, move paketi) paralel okuyarak eksik analizini tamamlıyorum.

Ana yapıyı gördüm. Şimdi birkaç yardımcı sınıfı (HitTestListener, DuplicateType/DuplicateSelectedEvent) ve kalan kolon testlerini okuyarak analiz netleştireceğim.

Birkaç kolon testini ve MockFileExplorer ile IndexColumn kaynağını da okuyarak analizi tamamlıyorum.

Analizi sağlamlaştırmak için birkaç doğrulama araması yapıyorum (SetPaceRequest, FilesDroppedEvent, DuplicateSelectedEvent testlerde geçiyor mu; eventstudio broadcast senkron mu).

Analizi tamamladım. İşte bulgularım:

# Evet, belirgin eksikler var

`pdfsam-ui-components`'ta seçim tablosu tarafı (SelectionTable ve çevresi) genel olarak iyi kapsamlı — `SelectionTableTest` tek başına ~40 TestFX testi içeriyor, move mantığı (`move` paketi) ve kolonlar ayrı ayrı test ediliyor. Ama karşılaştırınca şu boşluklar dikkat çekiyor:

## Yüksek öncelikli eksikler

**1. Duplicate (çoğaltma) akışı fiilen hiç test edilmemiş**
- `SelectionTableTest.java` içindeki `duplicate()` testi **yorum satırına alınmış** (satır 382-389). Tek kalan `clearInvalidatesDuplicatedItems` "Duplicate" menüsüne tıklayıp alt menüden tür seçmeden clear yayınlıyor — yani çoğaltma asla gerçekleşmiyor.
- `onDuplicate`'in `TOP / BOTTOM / UP / DOWN` dallarının hiçbiri tablo düzeyinde doğrulanmıyor; çoklu seçimle duplicate, duplicate sonrası `sort()` davranışı da yok. `DuplicateSelectedEvent`/`DuplicateType` için test dosyası bile yok.

**2. `onSetPace` / "Set as pace for all" sıfır kapsama**
- `SetPaceRequest` yalnızca main kaynakta geçiyor (SelectionTable.java:204, 615); testlerde hiç yok. `pageRangesForAllByContextMenu` testinin pace karşılığı yok, `initTopSectionContextMenu`'daki `hasPace` dalı da hiç çalıştırılmıyor (test tablosunda PaceColumn bulunmuyor).

**3. `FilesDroppedEvent` yayını doğrulanmıyor**
- Tablo drop'ta `FilesDroppedEvent(toolBinding, true, files)` yayınlıyor (SelectionTable.java:527) ama MockFileExplorer'lı testler yalnızca `hoverIndex` ve scroll'u kontrol ediyor; event'in doğru binding/parametreyle çıktığını doğrulayan dinleyici yok. Ayrıca `dragEntered/dragExited`'da placeholder'ın enable/disable olması test edilmemiş.

**4. Context menüsünün enable/disable durum makinesi assert edilmiyor**
- `selectionChangedConsumer` ile "Set destination", "Set as range for all", "Remove", "Copy", "Document properties", "Open", "Open Folder" tek/çok/temiz seçime göre disable ediliyor; move öğeleri `canMove`'a bağlanıyor. Testler hep **enabled** durumda tıklıyor; hiçbir disabled durumu doğrulanmıyor.
- **"Unlock selected" menü öğesi** (ENCRYPTED binding'i + `ShowPasswordFieldPopupRequest` yayını, satır 246-259) hiç test edilmemiş.

**5. Yabancı drag koruması test edilmemiş**
- `draggedIndices` yalnızca bu tablodan başlayan sürüklemeleri kabul ediyor (başka tablo/uygulama koruması, satır 496-500) — bu dal test edilmiyor; `dragConsume`'un dosyasız drag'i yok sayması da öyle.

## Orta öncelikli eksikler

- **`copy` içeriği**: sadece panonun boş olmadığı doğrulanıyor; "path, size, pages" formatı ve çoklu seçim sırası kontrol edilmiyor.
- **`saveStateTo`**: `victiminput.range.*`, `victiminput.step.*`, `victiminput.reverse.*` anahtarlarının yazılması assert edilmiyor (restore tarafı assert ediyor, save tarafı etmiyor).
- **Klavye kısayolları**: DELETE, Ctrl+C, Ctrl+O, Alt+O, Alt+↑/↓/Home/End, Ctrl+U, Ctrl+R, Alt+1/2/3/4 hiçbiri tetiklenmiyor — accelerator'lar yanlış tuşa bağlanırsa yakalanmaz.
- **`fallbackRequest` testi kırılgan**: kendi içinde hiçbir aksiyon yapmadan `isHit()` assert ediyor (satır 131-141); @Start'taki setup yayınlarının geç teslimine yaslanıyor. Bilinçli bir load yapılıp fallback doğrulanmalı.
- **`onLoadDocumentsRequest` hoverIndex'e ekleme**: `dropsOnFirstIndex` yalnızca `hoverIndex==0` olduğunu doğruluyor, dosyanın gerçekten 0. indekse eklendiğini değil.
- **`onMoveSelected`'ın `SelectionAndFocus.NULL` dalı** (seçim yokken gelen move isteği) ve `scrollTo` davranışı test edilmemiş.
- **`showPasswordFieldPopup` koordinat dalları** (scene null, owner göstermiyor, `requestingNode != this`) test edilmemiş.

## Toolbar ve Pane eksikleri

- **Toolbar'daki `add()` testi bilinçli olarak boş** ("TODO don't know how to test file choosers", SelectionTableToolbarTest.java:97-100) — `AddButton.loadDocuments` ve `loadList` (csv/txt → `PdfFilesListLoadRequest`) hiç test edilmiyor.
- **Toolbar butonları**: seçim temizlendikten sonra tekrar disable olmaları (`disableIfNoSelection`/`disableIfCannotMove`) test edilmiyor; `ClearButton.clear`'ın `ClearToolRequest(false, true)` parametreleri de assert edilmiyor (sadece "clear all settings" dalı doğrulanıyor).
- **`MultipleSelectionPaneTest` tek test içeriyor**: 4 listener'dan (PdfLoadRequest, DuplicateSelectedEvent, ClearToolRequest, RemoveSelectedEvent) yalnızca biri dolaylı yoldan test ediliyor; boş kolon dizisiyle `requireArg`, `saveStateTo`/`restoreStateFrom` delegasyonu test edilmemiş.
- **`TooltippedTextFieldTableCell`'ın doğrudan testi yok** (commit-on-focus-lost PageRanges üzerinden dolaylı); ESC ile `cancelEdit`, boş string commit test edilmemiş. Ayrıca `logEventOnclickOn` adlı test adı/content uyuşmazlığı içeriyor ( `iconsAreShown`'ın kopyası gibi duruyor).

## Küçük bir not

Testlerin çoğu `@Tag("NoHeadless")` — gerçek robot etkileşimi gerektirdikleri için headless CI'da koşmuyorlar. Yeni eklenecek testlerin event-broadcast doğrulamalı kısımları headless uyumlu yazılabilir; dolayısıyla görünen kapsama oranı CI'da çalışanın altında.

**Özet:** En değerli katkı sırasıyla → (1) duplicate menü aksiyonları, (2) "Set as pace for all", (3) menü öğelerinin enable/disable durumları, (4) `FilesDroppedEvent` doğrulaması, (5) toolbar Add butonu testinin doldurulması olur. İstersen bu eksiklerden bir kısmı için testleri yazabilirim.