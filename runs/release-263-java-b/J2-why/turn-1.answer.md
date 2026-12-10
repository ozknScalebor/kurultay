## Finding
**Bu normal bir durum, bir hata değil.** Merge aracında PDF eklendiğinde Pages sütununun bir süre boş kalmasının nedeni **asenkron PDF yükleme mimarisi**dir:

1. **Satır hemen eklenir** - `SelectionTable` yeni `SelectionTableRowData` ekler, `PdfDocumentDescriptor` içindeki `pages` özelliği başlangıçta **0** değerindedir (`PdfDocumentDescriptor.java:54`)

2. **Arka planda yükleme başlar** - `PdfLoadController` `PdfLoadRequest` alır ve `loadService.load()`'u **background thread**'de çalıştırır (`PdfLoadController.java:56,79`)

3. **Sayfa sayısı çıkarılır** - `DefaultPdfLoadService` PDF'i parse eder ve `descriptor.pages(document.getNumberOfPages())` çağırır (`DefaultSAMBoxLoader.java:43`)

4. **UI güncellenir** - `ObservableAtomicReference` tablo hücresini bilgilendirir, gerçek sayfa sayısı görünür

**Boş kalma süresi** = PDF'in parse edilme süresidir. `IntColumn.PAGES` hücre fabrikası (`IntColumn.java:49-53`) 0 veya negatif değerlerde boş string döndürür.

`LoadingColumn` (yükleme durumu göstergesi) bu sırada spinner gösterir (`LoadingColumn.java`), ancak Pages sütunu kendi içinde yükleme durumunu takip etmediği için boş kalır.

## Goal
Bu davranışın asenkron mimariden kaynaklı normal olduğunu açıklamak.

## Checks
- Akış doğrulandı: `SelectionTable.onLoadDocumentsRequest` → `PdfLoadController.request` → background executor → `DefaultPdfLoadService.load` → `DefaultSAMBoxLoader.accept` → `descriptor.pages()`
- `pages` başlangıç değeri 0 (`PdfDocumentDescriptor.java:54`)
- Hücre fabrikası ≤ 0 için boş gösterir (`IntColumn.java:49-53`)
- Yükleme arka planda (`PdfLoadController.java:56,79`)

Kod değişikliği gerekmez - bu tasarım gereği asenkron davranıştır.