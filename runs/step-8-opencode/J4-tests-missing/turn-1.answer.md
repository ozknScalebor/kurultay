Evet, birkaç eksik var. `SelectionTable.java` ile mevcut testleri karşılaştırdım:

**Gerçek eksikler:**

1. **`onDuplicate` (SelectionTable.java:557)** — En büyük eksik bu. Duplicate için yazılmış test `SelectionTableTest.java:382-389`'da **yorum satırına alınmış**; tek dolaylı test `clearInvalidatesDuplicatedItems`. TOP/BOTTOM/UP/DOWN duplikasyon mantığı (index hesabı, `.reversed()` sıralaması) hiç doğrudan test edilmemiş.
2. **`onSetPace` / "Set as pace for all" (SelectionTable.java:615)** — Hiçbir yerde test yok. Test tabloları hiç `PaceColumn` içermiyor, bu yüzden bağlam menüsündeki pace item'ı ve `SetPaceRequest` handler'ı tamamen örtüsüz (grep ile doğruladım; `PaceColumnTest` sadece kolonu test ediyor).
3. **"Unlock selected" menü item'ının disable binding'i (satır 254-258)** — ENCRYPTED durumuna göre enable olma mantığı test edilmemiş; sadece popup akışı dolaylı test ediliyor.
4. **Bağlam menüsü disable durumları** — `selectionChangedConsumer` ile bağlanan disable mantığı (ör. clear selection'da Remove/Copy disabled, tek seçimde Info/Open enabled) hiçbir yerde assert edilmiyor.
5. **`copySelectedToClipboard` içeriği** — `copy` testi sadece boş olmadığını kontrol ediyor; path/size/pages formatını doğrulamıyor.
6. **`saveStateTo`'da range/step/reverse** — save tarafında sadece dosya adları ve şifre assert ediliyor (satır 183-191); restore tarafı kapsamlı ama save tarafı eksik.
7. **`onLoadDocumentsRequest`'te hover index'e araya ekleme** — `dropsOnFirstIndex` sadece hoverIndex==0'ı kontrol ediyor; hover konumuna gerçekten ekleme yapılması ve out-of-bounds clamp durumu test edilmemiş.

**Şüpheli/hatalı testler:**

- `fallbackRequest` (satır 131-141): Listener'ı ekledikten sonra hiçbir broadcast olmadan `isHit()` assert ediyor — `HitTestListener` `hit=false` ile başlıyor; geçmesi `waitForAsyncFx` kuyruğundaki yarış durumuna bağlı, flaky/etkisiz bir test.
- `logEventOnclickOn` (satır 643-652): `iconsAreShown` ile birebir aynı gövde; ismine rağmen log event'i test etmiyor, kopya.

Drag-and-drop, move ve workspace restore tarafı ise oldukça iyi kapsanmış.