Boyut sütunu `LongColumn.SIZE` aracılığıyla ekleniyor (`LongColumn.LAST_MODIFIED` üzerinde tutulduğu için `LongColumn` içe aktarma işlemi gerekli kalıyor). Şimdi kaldırıyorum:

Tamamlandı. Extract aracının dosya tablosundan Size sütununu kaldırdım:

**`pdfsam-tools/pdfsam-extract/src/main/java/org/pdfsam/tools/extract/ExtractSelectionPane.java`**
- Tablo tanımından `LongColumn.SIZE` çıkarıldı; tablo artık şu sütunları içeriyor: (yükleme göstergesi), Name, Pages, Last Modified.
- `LongColumn` import'u kaldırılmadı çünkü `LongColumn.LAST_MODIFIED` hâlâ kullanılıyor.

Modülün testleri Size sütununa referans vermiyordu, bu yüzden başka değişiklik gerekmedi.