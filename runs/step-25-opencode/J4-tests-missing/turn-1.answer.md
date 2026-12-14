Baktım; evet, birkaç eksik ve bir de kırık test var. `SelectionTable` (pdfsam-ui-components/.../multiple/SelectionTable.java) ile testleri (SelectionTableTest, SelectionTableWithoutMoveTest, SelectionTableWithoutDuplicateTest) karşılaştırınca:

**Kırık/ölü test**
- `fallbackRequest` (SelectionTableTest.java:131): Hiç olay yayınlamadan `listener.isHit()` iddiasında bulunuyor; `hit` başlangıçta `false` olduğu için bu test koşarsa düşmeli. İçindeki `assertTrue(event.fallback())` de asla çalışmıyor. Sınıf `@Tag("NoHeadless")` olduğu ve pom.xml:52'de `NoHeadless` varsayılan build'den hariç tutulduğu için fark edilmemiş gibi.
- `logEventOnclickOn` (SelectionTableTest.java:643): Adına rağmen log olayını test etmiyor; `iconsAreShown` ile birebir aynı, gereksiz kopya.

**Hiç test edilmeyen davranışlar**
1. `onSetPace` / `SetPaceRequest` (SelectionTable.java:615): "Set as pace for all" menü öğesi ve dinleyici hiçbir testte yok (PaceColumn'un kendisi testli ama tablo entegrasyonu değil). Test kurulumunda PaceColumn da kullanılmamış.
2. `onDuplicate` (SelectionTable.java:557): `DuplicateType.TOP/UP/DOWN/BOTTOM` yerleştirme davranışları doğrulanmıyor; `duplicate()` testi yorum satırına alınmış (SelectionTableTest.java:382-389), `clearInvalidatesDuplicatedItems` yalnızca referans salımına bakıyor. `DuplicateSelectedEvent` doğrudan hiç yayınlanmıyor.
3. Tüm klavye kısayolları (Delete, Ctrl+C, Alt+O, Ctrl+R, Ctrl+P, Ctrl+U, Alt+ok/Home/End, Alt+1/2/3/4) test edilmemiş.
4. "Unlock selected" menü öğesi (SelectionTable.java:246-259): `ShowPasswordFieldPopupRequest` yayını ve yalnızca şifreli satır seçiliyken açılan `disable` bağlaması test dışı. `showPasswordFieldPopup` dinleyicisi de dolaylı yoldan bile kapsanmamış.
5. Bağlam menüsü öğelerinin seçime göre enable/disable mantığı (`selectionChangedConsumer`): örn. çoklu seçimde "Set destination"/"Open"/"Document properties"in kapanması doğrulanmıyor; Without* testleri sadece öğenin varlığına bakıyor.

**Kısmi kapsanan, kenar durumları eksik**
6. Sürükle-bırak: başka tablo/uygulama örneğinden gelen sürüklemenin yok sayılması (`draggedIndices`, SelectionTable.java:486-500) test edilmemiş; `drag-hovered-row-top/bottom` pseudo-class'ları hiç doğrulanmamış; `hoverIndex` için sadece "ilk satıra bırakma" var, "aşağı bırakma" senaryosu ve autoscroll'in DRAG_EXITED'de durması yok.
7. `onLoadDocumentsRequest`'in hover indeksine (tablo ortasına) ekleme senaryosu yok.
8. `copySelectedToClipboard`: test içeriğin boş olmadığını söylüyor, "yol, boyut, sayfa" formatını doğrulamıyor.
9. `saveStateTo`: range/step/reverse anahtarlarını kaydetmesi doğrulanmıyor (restore tarafı testli, save tarafı sadece size + dosya yoluna bakıyor).

Öncelik sırasıyla bence en önemlileri: kırık `fallbackRequest` testini düzeltmek, `onDuplicate` ve `onSetPace` için doğrudan testler eklemek ve Unlock-selected akışını kapsamak.