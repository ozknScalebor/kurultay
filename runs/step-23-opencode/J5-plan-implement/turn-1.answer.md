Plan hazır – henüz hiçbir şeyi değiştirmedim. İşte plan:

## Plan: Rotate aracının dosya tablosundan "Last modified" sütununu kaldırma

**Mevcut durum:**
- Rotate aracının seçim tablosu `RotateSelectionPane.java:48-53` dosyasında kuruluyor ve `LongColumn.LAST_MODIFIED` sütunu `super(...)` çağrısına son argüman olarak geçiliyor.
- `LongColumn` enum'u (`pdfsam-ui-components`) ortak bir bileşen; `LAST_MODIFIED`'ı diğer araçlar (merge, extract, alternate-mix) da kullanıyor. Yani **ortak bileşene dokunmuyoruz**, sadece Rotate bu sütunu istemeyecek.

**Yapılacak değişiklik (tek dosya):**
1. `pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java:52` – `super(...)` çağrısından `LongColumn.LAST_MODIFIED` argümanını çıkar; sonda kalan `new PageRangesColumn(...)` satırının sonundaki virgülü da sil.
2. `LongColumn` import'u (satır 25) **kalacak** – `LongColumn.SIZE` hâlâ kullanılıyor.

**Test etkisi:**
- `pdfsam-rotate` modülünde sütunlara referans veren test yok (grep ile doğruladım), test değişikliği gerekmiyor.
- `LongColumn.LAST_MODIFIED`'ı kullanan diğer modüller etkilenmiyor çünkü ortak koda dokunulmuyor.

**Doğrulama:**
- `mvn -pl pdfsam-tools/pdfsam-rotate -am test` ile rotate modülünü (ve bağımlılıklarını) derleyip testleri koşturmak.

Onaylarsan değişikliği uygulayayım.