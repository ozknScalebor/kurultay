Rotasyon aracının dosya tablosunu bulmak için kod tabanını inceleyeceğim ve planı yazmadan önce "Last modified" sütununun nerede tanımlandığını göstereceğim.

Rotate aracı `pdfsam-tools/pdfsam-rotate` altında yer alıyor. Onu ve shared file-table bileşenlerinin nerede olduğunu inceleyeyim.

`RotateSelectionPane.java` dosyasında bulundu. "Last modified" sütununun nasıl tanımlandığını ve bağlanacağı noktaları anlamak için dosyayı okuyayım.

Değişiklik noktası tamamen nettir. Değişkenlerin nerede kullanıldığına dair kesin bir plan yapabilmek için paylaşılan sütun sınıflarını ve ilgili testleri doğrulamama izin verin.

Şimdi, sekme yapısına bağlı olabilecek testleri ve `MultipleSelectionPane`/`LongColumn` tanımlarını kontrol edeyim.

Şu ana kadar her şey net. Plan, hangi değişiklikleri yapmamanız gerektiğini kesinleştirmek için bir son kontrole — `LongColumn.LAST_MODIFIED` kullanan diğer araçlar — izin veriyor.

İnceleme tamamlandı. İşte plan — **henüz hiçbir şeyi değiştirmedim**.

## Plan: Rotate aracının dosya tablosundan "Last modified" sütununu kaldırma

### Bulgular

- Rotate aracının dosya tablosu `RotateSelectionPane` tarafından oluşturuluyor:
  `pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java` (satır 48–53)
- Sütunlar `MultipleSelectionPane` kurucusuna **varargs** olarak geçiliyor (`TableColumnProvider<?>... columns`), dolayısıyla listeden bir sütunu silmek güvenli:
  ```java
  super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
          IntColumn.PAGES,
          new PageRangesColumn(i18n().tr("Set pages you want to rotate (ex: 2 or 5-23 or 2,5-7,12-)")),
          LongColumn.LAST_MODIFIED);   // ← kaldırılacak tek öğe
  ```
- "Last modified" başlığı aslında `LongColumn.LAST_MODIFIED` sabitinden geliyor (i18n etiketi: `"Modified"`), tanımı `pdfsam-ui-components\...\selection\multiple\LongColumn.java:85` içinde.

### Yapılacak değişiklik (tek dosya)

1. **`RotateSelectionPane.java`** — kurucudaki varargs listesinden `LongColumn.LAST_MODIFIED` öğesini ve önündeki virgülü kaldır. `LongColumn` import'u **kalmalı** (`LongColumn.SIZE` hâlâ kullanılıyor).

### Bilinçli olarak DOKUNULMAYACAKLAR

- **`LongColumn.LAST_MODIFIED` enum sabiti silinmeyecek** — aynı sütun şu araçlarda da kullanılıyor: `AlternateMixSelectionPane`, `ExtractSelectionPane`, `MergeSelectionPane`.
- **Testler değişmeyecek** — `RotateSelectionPaneTest` sütun yapısına değil yalnızca parametre oluşturmaya dayanıyor; `LongColumnTest` enum'un kendisini test ediyor.
- **i18n dosyaları değişmeyecek** — `"Modified"` çevirisi diğer araçlar tarafından hâlâ kullanılıyor.

### Doğrulama

- Modülü derleyip testlerini koştur:
  `mvn -pl pdfsam-tools/pdfsam-rotate -am test`
- (İsteğe bağlı) GUI'yi çalıştırıp Rotate aracında tabloda sütun sırasının **Name → Size → Pages → Page ranges** olduğunu, sütun ekleyip/kaldırmada ve tabloyu kaydet/geri yüklemede sorun olmadığını gözle kontrol et.

Risk düşük: tek satırlık silme, paylaşılan kod etkilenmiyor, test bağımlılığı yok. Onay verirsen değişikliği uygulayayım.