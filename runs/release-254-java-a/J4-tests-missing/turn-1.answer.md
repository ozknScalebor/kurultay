## Finding

Evet, eksikler var — çoğu "test dosyası yok" değil, **var olan test sınıflarında devre dışı bırakılmış/hiç tetiklenmemiş davranışlar**. `pdfsam-ui-components/src/test/java/org/pdfsam/ui/components/selection/multiple/` altındaki tablo testleri (SelectionTableTest, SelectionTableToolbarTest, MultipleSelectionPaneTest, kolon ve move/ testleri) genel olarak yoğun; tespit ettiğim boşluklar:

1. **`onDuplicate` fiilen test edilmiyor** — kodda en karmaşık metot (`SelectionTable.java:556-575`, TOP/UP/DOWN/BOTTOM dalları, `reversed()` ile min/max index'e ekleme). Ona yazılan test **yorum satırına alınmış**: `SelectionTableTest.java:382-389`. Geriye kalan `clearInvalidatesDuplicatedItems` (`SelectionTableTest.java:370-380`) "Duplicate" alt menüsünün üstüne tıklıyor; bu tıklama menüyü açar ama çoğaltma eylemini tetiklemez, dolayısıyla test adının iddiasını doğrulamıyor. 4 dalın hiçbiri kapsanmıyor.
2. **`onSetPace` / "Set as pace for all" hiç test edilmedi** — hiçbir test tablosu `PaceColumn` içermiyor; pace menü dalı (`SelectionTable.java:201-210`) ve dinleyici (`SelectionTable.java:615-617`) hiç çalışmıyor. Karşılığı olan "Set as range for all" testli (`SelectionTableTest.java:555-565`, `MultipleSelectionPaneTest.java:95-104`).
3. **`ReverseColumn` için hiç test yok** (`ReverseColumn.java:32-50`); `reverse` property'sini bağlayan `setCellValueFactory` hiçbir testte kullanılmıyor.
4. **Toolbar Add butonu boş stub**: `SelectionTableToolbarTest.java:97-100` — `add() { // TODO don't know how to test file choosers }`; `AddButton.loadDocuments`/`loadList` (`SelectionTableToolbar.java:97-113`) kapsanmıyor.
5. **"Unlock selected" menü öğesi test edilmedi** (`SelectionTable.java:246-259` → `ShowPasswordFieldPopupRequest`); yalnızca request sınıfı testli.
6. **Bağlam menüsü enable/disable kuralları doğrulanmıyor** (`selectionChangedConsumer` zincirleri, `SelectionTable.java:187-338`).
7. **`MultipleSelectionPane` toplam etiketi yalnızca `PdfLoadRequest` yoluyla testli** (`MultipleSelectionPaneTest.java:93-104`); `DuplicateSelectedEvent`/`ClearToolRequest`/`RemoveSelectedEvent` dinleyicileri (`MultipleSelectionPane.java:75-82`) ve kurucudaki `requireArg` (`MultipleSelectionPane.java:58`) test dışı.
8. **Şüpheli test**: `SelectionTableTest.fallbackRequest` (`SelectionTableTest.java:130-141`) dinleyiciyi kaydettikten sonra hiçbir eylem olmadan `assertTrue(listener.isHit())` diyor; `HitTestListener.isHit()` başlangıçta `false` (`HitTestListener.java:31,38`). Muhtemelen kırık — tek test çalıştırmasıyla doğrulanmalı.

Önemsizler: `DuplicateSelectedEvent`/`DuplicateType` (boş record/enum), `IndexColumn` (dolaylı, `SelectionTableTest.java:294-301`), `TooltippedTableCell`/`TooltippedTextFieldTableCell` (`editCommitOnFocusLost` ile kısmen).

Not: `NoHeadless` hariç tutması yalnızca `env.CI=true` iken uygulanır (`pom.xml:38-65`); robot içeren yeni testler mevcut kurala uygun `@Tag("NoHeadless")` almalı, doğrudan event yayınıyla çalışanlar headless'ta da koşabilir.

## Goal

Seçim tablosunun test edilmemiş davranışları (öncelikle duplicate, pace, reverse) gerçek testlerle kapsanması; boş stub ve muhtemelen kırık `fallbackRequest` testinin giderilmesi. Üretim kodu değişmeyecek.

## Steps

1. `SelectionTableTest`: yorumdan çıkarılmış `duplicate()` testini menü gezinmesiyle geri getir (`robot.moveTo(i18n().tr("Duplicate")).clickOn(i18n().tr("Duplicate Up"))`); her `DuplicateType` için `DuplicateSelectedEvent`'i doğrudan yayınlayıp satır sırasını somut sayılarla assert eden 4 test ekle (duplicate sonrası `sort()` çağrıldığından aynı adda iki satırın bitişikliği de doğrulanmalı).
2. `clearInvalidatesDuplicatedItems` gerçekten çoğaltma yapacak şekilde düzelt (alt menüden eylem seç ya da event yayınla), sonra `ClearToolRequest` ile `hasReferences() == false` assert et.
3. Pace kapsaması: tabloya `PaceColumn` ekleyen test varyantıyla "Set as pace for all" menüsünü ve `SetPaceRequest` yayınıyla `onSetPace`'i test et.
4. Yeni `ReverseColumnTest`: başlık, `setCellValueFactory` bağlaması (değer değişiminde observable güncellenmeli), `CheckBoxTableCell` factory'si.
5. `SelectionTableTest`: "Unlock selected" testi — satırı `ENCRYPTED` yap, seç, sağ tıkla, `ShowPasswordFieldPopupRequest` dinleyicisinin vurulduğunu doğrula (`@Tag("NoHeadless")`).
6. Bağlam menüsü durum kuralları: çoklu/clear seçimde `MenuItem.isDisabled()` assertleri.
7. `MultipleSelectionPaneTest`: `RemoveSelectedEvent`/`ClearToolRequest`/`DuplicateSelectedEvent` sonrası `#total-label` yeniden hesabı; kolonsuz kurucuda `IllegalArgumentException`.
8. `fallbackRequest`: ya gerçek bir fallback akışı kurarak düzelt ya da kaldır (uygulama adımında test çalıştırılarak karar ver).
9. `SelectionTableToolbarTest.add()` stub'ı kapsam dışı bırakılıyor: FileChooser statik `Choosers` fabrikası mock'lanamıyor, projede `mockStatic` altyapısı yok; istenirse ayrı refactoring görevi.

## Checks

- `xvfb-run mvn -Djava.awt.headless=true -Dtestfx.robot=glass -Dtestfx.headless=true -Dprism.order=sw --batch-mode --update-snapshots verify && mvn --batch-mode --update-snapshots verify`
- Hızlı geri bildirim: `mvn --batch-mode --update-snapshots -pl pdfsam-ui-components -am -Dtest=SelectionTableTest test` (ve `MultipleSelectionPaneTest`)
- 1. adımdan önce mevcut `fallbackRequest` ve `clearInvalidatesDuplicatedItems` tek başına çalıştırılıp bugünkü durumları not edilecek.

## Risks and open questions

- `onDuplicate` boş seçimde `Optional.get()` ile `NoSuchElementException` atabilir (`SelectionTable.java:564,569`); guard eklenmesi davranış değişikliğidir ve bu test planının kapsamı dışında tutuldu.
- `fallbackRequest`'in bugün geçip geçmediği ancak test çalıştırıldığında kesinleşir.