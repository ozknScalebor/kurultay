Alternate mix aracının dosya tablosundan Pace sütununu kaldırmak için önce ilgili dosyaları inceleyeyim.

"Pace" genel aramada gereksiz eşleşmeler verdi (Space, Replace vb.). `PaceColumn` için spesifik arama yapayım.

PaceColumn yalnızca alternate mix panesi tarafından kullanılıyor. `SelectionTable` içinde PaceColumn'a bağlı davranışlar var (satır 172, 204) — sütunu kaldırmak bunları etkilemeden güvenli mi kontrol edeyim.

SelectionTable, PaceColumn yokluğunu zaten güvenli şekilde ele alıyor (`hasPace` false olunca "Set as pace for all" menü öğesi eklenmiyor). Daha önce yapılan sütun kaldırma düzenini görmek için mevcut değişikliklere bakayım.