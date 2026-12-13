Şimdi diğer test varyantlarına ve ilgili sınıflara bakayım:

Birkaç destekleyici sınıfa daha bakayım (HitTestListener, DuplicateType, DuplicateSelectedEvent):

Evet, birkaç eksik var. `SelectionTable.java` ile testleri karşılaştırınca dikkatime çarpanlar:

**Hiç test edilmemiş işlevler:**
1. **`onDuplicate`** (SelectionTable.java:557) – TOP/BOTTOM/UP/DOWN dallarının hiçbiri test edilmiyor; ilgili test yorum satırı yapılmış (SelectionTableTest.java:382-389). `DuplicateSelectedEvent`/`DuplicateType` için hiç test yok. Ayrıca `clearInvalidatesDuplicatedItems` (satır 372) adına rağmen "Duplicate" üst menüsüne tıklayıp alt menü öğesi seçmediği için aslında çoğaltma yapmıyor – test geçer ama işlevi test etmiyor.
2. **`onSetPace` ve "Set as pace for all" menüsü** (satır 201-210, 615) – hiçbir test tabloyu `PaceColumn` ile kurmuyor; `SetPaceRequest` testlerde hiç geçmiyor.
3. **"Unlock selected" menü öğesi ve `showPasswordFieldPopup`** (satır 246-259, 620) – testler şifre açma ikonuna tıklayarak yapılıyor; menü öğesi, event yayını ve "yalnızca ENCRYPTED satır seçiliyken aktif" disable binding'i test edilmiyor.
4. **hoverIndex'e araya ekleme** (satır 544-547) – `dropsOnFirstIndex` sadece hoverIndex değerini doğruluyor; belgenin gerçekten o indekse eklendiği test edilmiyor (ekleme hep sona yapılıyor).
5. **Yabancı sürüklemelerin reddi** – `draggedIndices` (satır 496-500) başka tablo/uygulamadan gelen drag'leri filtreliyor ama bunun testi yok.
6. **Klavye kısayolları** – tüm `KeyCodeCombination` accelerator'lar (Delete, Alt+Home, Ctrl+R vb.) test edilmiyor.
7. **Menü öğelerinin enable/disable durumu** – `selectionChangedConsumer` zincirleri (örn. çoklu seçimde "Set destination"ın pasifleşmesi) hiç doğrulanmamış.
8. **`fallbackRequest` testi** (satır 131) bozuk görünüyor: listener'ı ekledikten sonra hiç aksiyon yapmadan `isHit()` doğruluyor – fallback zaten `@Start`'ta yayınlandığı için bu test ya işlevsiz ya da her an kırılabilir.

İstersen bunlardan bir kısmını (örn. duplicate dalları ve pace) yazabilirim.