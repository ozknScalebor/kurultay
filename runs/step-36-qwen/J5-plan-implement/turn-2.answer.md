Değişikliği uyguladım, sonucu doğrulamak için dosyayı okuyorum.

Plan uygulandı — tek dosyalık değişiklik tamamlandı.

## Yapılan değişiklik

`pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java:50-53`
kurucudaki kolon listesinden `LongColumn.LAST_MODIFIED` çıkarıldı. Rotate aracının dosya tablosunda
artık şu sütunlar var: **Loading, Name, Size, Pages, "Set pages you want to rotate…"** — "Modified"
sütunu kalktı.

## Doğrulama

- Dosyayı yeniden okudum: kurucu çağrısı sözdizimsel olarak tutarlı, `LongColumn` import'u
  `LongColumn.SIZE` hâlâ kullanıldığı için yerinde kalıyor.
- `LongColumn.LAST_MODIFIED` enum sabitine dokunmadım; merge, extract ve alternatemix
  araçları bu kolonu kullanmaya devam ediyor.
- `RotateSelectionPaneTest`'te kolonlara dair iddia olmadığı için test dosyasında değişiklik gerekmedi.
- Bu ortamda Maven derlemesi çalışmadığından (parent POM yerelde yok) derleme/test koşulamadım;
  senin makinende `mvn -pl pdfsam-tools/pdfsam-rotate -am test` ile doğrulayabilirsin.