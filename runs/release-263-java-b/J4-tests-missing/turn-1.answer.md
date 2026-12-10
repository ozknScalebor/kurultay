pdfsam-ui-components modülündeki `SelectionTable` unit testlerinde şu eksiklikler mevcut:

## 1. Kısıtlama Mantığının Sadece UI Seviyesinde Test Edilmesi
`SelectionTableWithoutDuplicateTest` ve `SelectionTableWithoutMoveTest` sadece context menü öğelerinin gizlendiğini doğruluyor. Ancak constructor parametreleri (`allowDuplicate=false`, `allowMove=false`) verildiğinde **programatik event'lerin** (`PdfLoadRequest` tekrarı, `MoveSelectedRequest` broadcast) gerçekten engellenip engellenmediği test edilmiyor. Mevcut `moveSelected()` testi sadece izin verilen durumu kapsıyor.

## 2. Drag & Drop Kenar Durumları Eksik
Mevcut testler (`dragRowDown`, `dragMultipleRowsUp`, `draggedRowsAreDimmedUntilDropped`) satır arası sıralamayı kapsıyor ancak şunlar yok:
- Tablo **dışına** bırakma (drop outside bounds → `getHoverIndex() == -1`)
- Aynı satıra bırakma (no-op kontrolü)
- Boş tabloya bırakma
- ESC tuşu ile sürükleme iptali

## 3. Klavye Navigasyonu ve Kısayollar Tamamen Eksik
Hiçbir test klavye etkileşimini kapsamıyor:
- Ok tuşları (↑/↓) ile seçim değiştirme
- `DELETE` → `RemoveSelectedEvent` broadcast
- `Ctrl+A` → tümünü seçme
- `Space` → seçim toggle
- `Enter`/`F2` → hücre düzenleme başlatma

## 4. Sütun Sıralama (Sorting) Testi Yok
`FileColumn.NAME`, `LongColumn.SIZE`, `IntColumn.PAGES` gibi sütunların header tıklamasıyla artan/azalan sıralama yapıp yapmadığı test edilmiyor. `indexColumn()` sadece indeks kolonunu kontrol ediyor.

## 5. Sayfa Aralığı (PageRangesColumn) Validasyonu Zayıf
`editCommitOnFocusLost` ve `pageRangesForAllByContextMenu` testleri var ancak geçersiz girişler test edilmiyor:
- Sayısal olmayan: `"abc"`, `"1-2-3"`
- Ters aralık: `"5-2"`
- Sıfır/negatif: `"0"`, `"-1"`
- Boş string veya sadece boşluk

## 6. Yükleme Durumu Geçişleri (LoadingColumn) Görsel Olarak Test Edilmiyor
`PdfDescriptorLoadingStatus` geçişleri (LOADING → LOADED → ERROR) UI'da nasıl yansıdığını doğrulayan test yok. `encryptedThrowsRequest` sadece event broadcast'ini kontrol ediyor, loading ikonunun hata durumuna geçişini değil.

## 7. Event Payload Doğrulaması Eksik
`onEvent(SelectionChangedEvent event)` metodu event alınıyor ancak **içeriğin** (hangi indeksler seçili) doğrulandığı assertion yok.

## 8. `ClearToolRequest` İşleme Test Edilmiyor
Importlarda `ClearToolRequest` var ancak tabloyu tamamen temizleyen bu event'in tüm satırları kaldırıp `SelectionChangedEvent` tetikleyip tetiklemediği test edilmiyor.

## 9. Workspace Geri Yükleme Hata Senaryoları Eksik
`restoreStateFromEmpty`, `restoreStateFromSizeZero` var ancak:
- Bozuk/geçersiz JSON
- Versiyon uyumsuzluğu
- Eksik alanlar (missing fields)
durumları test edilmiyor.

## 10. Tema/Locale Değişimi ve Accessibility Testleri Yok
- `ChangeLocaleRequest` sonrası kolon header'larının güncellenmesi
- Dark/Light tema geçişinde renderer renkleri
- Screen reader için `AccessibleRole`/`AccessibleText`
- Focus traversal order

## Mevcut Test Kapsamı Özeti
| Test Sınıfı | Kapsanan | Eksik Kritik Alanlar |
|-------------|----------|----------------------|
| `SelectionTableTest` | Temel seçim, drag-drop (satır arası), move, copy, page ranges basit edit, encrypted, restore, loading icon | Yukarıdaki 1-10 maddeler |
| `SelectionTableWithoutDuplicateTest` | Sadece "Duplicate" menü gizliliği | Programatik engelleme |
| `SelectionTableWithoutMoveTest` | Sadece Move menü gizliliği | Programatik engelleme, event handler devre dışı kalma |

**Not:** Test dosyaları `pdfsam-ui-components/src/test/java/org/pdfsam/ui/components/selection/multiple/` altındadır. Proje TestFX + JUnit 5 + `ClearEventStudioExtension` kullanıyor; yeni testler bu altyapıya eklenebilir.