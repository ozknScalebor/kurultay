`Size` sütunu `LongColumn.SIZE` aracılığıyla ekleniyor (ExtractSelectionPane.java:47). Bunu kaldırıyorum:

Şimdi testlerde `Size` sütununa referans var mı kontrol edeyim:

Build hatası benim değişikliğimle ilgili değil (pdfsam-i18n modülündeki ortam kaynaklı bir sorun). Sadece extract modülünü derlemeyi deneyeyim:

Derleme başarılı. Testleri de çalıştırayım:

Tamamlandı. Extract aracının dosya tablosundan `Size` sütununu kaldırdım (pdfsam-tools\pdfsam-extract\src\main\java\org\pdfsam\tools\extract\ExtractSelectionPane.java:46).

- `LongColumn.SIZE` sütunu tablodan çıkarıldı; `LongColumn` import'u `LAST_MODIFIED` sütunu için hâlâ kullanıldığından korundu.
- Derleme ve modül testleri başarıyla geçti (tabloda `Size`'a referans veren test yoktu).