Kurultay adım sınırına ulaştı; düzenlemeleri tamamladım ama Maven doğrulamasını çalıştıramadan bitiriyorum. İşte rapor:

## Bulduklarım
- Araçların çoklu dosya tabloları tek bir bileşenden kuruluyor: `SelectionTable` (pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/SelectionTable.java:117). Sütunlar `SelectionTableColumn` arayüzünü uygulayan enum'larla tanımlanıyor (`FileColumn`, `IntColumn`, `LongColumn`, …) ve araçlar bunları kendi `*SelectionPane` kurucularında