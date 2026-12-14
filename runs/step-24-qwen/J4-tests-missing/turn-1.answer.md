pdfsam-ui-components içindeki seçim tablosunu ve testlerini inceleyip eksikleri değerlendireceğim.

Seçim tablosunun ana sınıfı ve mevcut testlerini okuyorum.

İki dosyanın kalan bölümlerini de okuyorum.

Şimdi diğer tablo test varyantlarını (WithoutMove, WithoutDuplicate, Toolbar) kontrol ediyorum.

Toolbar testlerini ve birkaç yardımcı sınıfı kontrol edeyim; ayrıca Duplicate ile ilgili test var mı bakıyorum.

`HitTestListener` varsayılanı `false` — bu, `fallbackRequest` testini şüpheli yapıyor. Birkaç şeyi daha doğrulayayım: Duplicate sınıflarının kaynağı, pom'daki surefire yapılandırması ve git geçmişi.

Git geçmişi sığ (tek commit). Parent pom'daki surefire yapılandırmasına ve Duplicate sınıflarına bakıyorum.

Kritik bir nokta buldum: CI'da `NoHeadless` etiketli testler dışlanıyor ve `SelectionTableTest` sınıfı tamamen o etiketli. `fallbackRequest` testinin gerçekten çalışıp çalışmadığını doğrulamak için ortamı kontrol edeyim.

CI ortamı doğrulandı (`CI=true` → `NoHeadless` testler CI'da hiç çalışmıyor). `fallbackRequest` testinin gerçekten kırmızı olduğunu kanıtlamak için JDK 25 ile lokalde çalıştıracağım. Önce modülün bağımlılıklarını ve lokal repo durumunu kontrol edeyim.

`pdfsam-injector` eksik. Önce lokal toolchains dosyasını hazırlayıp onu kuruyorum, ardından `fallbackRequest` testini çalıştıracağım.

`pdfsam-injector` bu reactor'ın modülü değilmiş — harici bir bağımlılık. Pom'dan groupId/version'ına bakıyorum.

Bağımlılık Maven Central'dan çözülür. Şimdi tek testi çalıştırıyorum:

Beklenmedik şekilde `fallbackRequest` GEÇTİ. Statik analizimde kaçırdığım bir mekanizma olmalı — muhtemelen eventstudio'nun `add` çağrısında son olayı replay etmesi. Bunu doğrulayayım:

Doğrulama tamam. Eventstudio'nun `Station` sınıfında `queues` + `broadcastEnqueuedEventsFor` mekanizması var: dinleyici yokken yayınlanan olaylar kuyruklanıyor ve dinleyici eklendiğinde replay ediliyor. Yani `fallbackRequest` aslında geçerli bir test (lokalde çalıştırıp geçtiğini doğruladım: `Tests run: 1, Failures: 0`).

# Değerlendirme: Evet, anlamlı boşluklar var

**İyi kapsananlar:** workspace save/restore (şifreli + geriye dönük uyumlu dahil), temizleme, seçim olayları, context menü üzerinden remove/move/ranges/set-destination/open/open-folder/info/copy, satır sürükle-bırak sıralama (down, çoklu up, dimming, autoscroll), workspace restore, kolon testleri ve move mantığı (`move/` paketinde kapsamlı).

**Gerçek boşluklar (önem sırasıyla):**

1. **Duplicate özelliği hiç test edilmiyor.** `onDuplicate` handler'ı ve `DuplicateSelectedEvent`/`DuplicateType` (TOP/BOTTOM/UP/DOWN ekleme mantığı) için test dizininde tek bir referans bile yok (grep ile doğruladım). `SelectionTableTest`'teki tek context-menu testi yorum satırına alınmış (`duplicate()`), `clearInvalidatesDuplicatedItems` ise sadece alt menüyü açıp gerçek çoğaltma yapmıyor. En büyük boşluk bu.

2. **"Set as pace for all" hiç oluşturulmuyor bile.** Test kurulumundaki kolon listesinde `PaceColumn` yok, dolayısıyla `hasPace=false` → menü öğesi hiç yaratılmıyor ve `onSetPace` handler'ı hiç çalışmıyor. (Kaynak: `SelectionTable.java:520-523`)

3. **"Unlock selected" menü öğesi ve disable-state mantığı.** Öğenin `ShowPasswordFieldPopupRequest` yayını sadece loading-ikonu yoluyla test ediliyor; context menü yolu yok. Ayrıca `selectionChangedConsumer` zincirinin tüm disable/enable davranışı (çoklu seçimde "Set destination" disabled, şifreli satır yokken unlock disabled vb.) hiçbir yerde assert edilmiyor.

4. **`FilesDroppedEvent` yayını doğrulanmıyor.** `dropsOnFirstIndex` sadece `hoverIndex`'i, `scrollsTableWhenEdgeReached` sadece scroll'u kontrol ediyor; dosya bırakıldığında gerçekten olay yayınlandığı hiç assert edilmiyor.

5. **`hoverIndex` ile araya ekleme.** `onLoadDocumentsRequest` belgeleri hover konumuna ekliyor (`SelectionTable.java:539-552`) ama hiçbir test yükleme sırasında araya ekleme davranışını doğrulamıyor.

6. **Dış drag koruması.** `draggedIndices`'in diğer tablo/uygulama örneklerinden gelen index'leri boş listeyle reddetmesi (javadoc'ta belirtilen güvenlik davranışı) ve dosyasız dragboard'ların yutulması test edilmiyor.

**Meta bulgu (en kritik olanı olabilir):** `SelectionTableTest` sınıf seviyesinde `@Tag("NoHeadless")`, `SelectionTableWithoutMoveTest` de öyle; `SelectionTableWithoutDuplicateTest`'in tek testi de NoHeadless. Parent `pom.xml:46-53`'teki `no-headless-failing-tests` profili `CI=true` iken `NoHeadless`'ı dışlıyor — yani **bu CI makinesinde seçim tablosunun ana test sınıfları hiç çalıştırılmıyor**. Yukarıdaki 1–3. boşlukların kimsenin fark etmemesinin sebebi büyük ihtimalle bu.

**Küçük/öncelik düşük:** klavye kısayolları (tümü test dışı — kod tabanının geneli için kabul edilebilir), clipboard içeriğinin formatı (sadece boş olmadığı assert ediliyor), yukarı yönlü autoscroll dalı.

İstersen 1–2. maddeler için test ekleyebilirim (ör. `PaceColumn`'lı bir kurulumda "Set as pace for all" + `DuplicateSelectedEvent` yayınlayarak `onDuplicate`'in dört yönünü doğrulayan testler).