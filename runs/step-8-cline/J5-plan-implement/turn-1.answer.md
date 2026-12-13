Rotate aracının dosya tablosunu inceleyip "Last modified" sütununu kaldırmak için bir plan hazırlayacağım. Önce ilgili kodu bulayım.

Rotasyon aracı, paylaşılan bir seçim tablosu bileşeni gibi görünüyor. Rotasyon aracının tabloyu nasıl kullandığını ve sütunların nerede tanımlandığını inceleyeyim.

Şimdi, Rotate aracının tabloyu nasıl yapılandırdığını ve tablo sağlayıcılarının nasıl çalıştığını inceleyeyim.

Şimdi, hangi sütunların iletildiğini görmek için Rotate'in `RotateSelectionPane` dosyasını ve diğer araçların nasıl karşılaştırma yaptığını kontrol edeyim.

Son olarak yapının geri kalanını doğrulayayım — MultipleSelectionPane yapıcı imzası, Rotate test modülü ve yapı kurulumu.

Düzenlemeyi etkileyebilecek herhangi bir sütun varsayımı olup olmadığını kontrol etmek için `RotateSelectionPane` için mevcut testi kontrol edeyim.

Planı hazırladım. Yaptığım araştırmanın sonuçları ve önerilen adımlar aşağıda (henüz hiçbir değişiklik yapmadım):

## Mevcut Durum (Araştırma Sonuçları)

**"Last modified" sütunu nerede?** Rotate aracının dosya tablosu, `LongColumn.LAST_MODIFIED` enum değeri tarafından sağlanıyor. Başlık i18n üzerinden `"Modified"` olarak çevriliyor (`pdfsam-ui-components\src\main\java\org\pdfsam\ui\components\selection\multiple\LongColumn.java`, satır 85–128).

**Sütunlar nerede tanımlanıyor?** Rotate aracının tablosu `RotateSelectionPane` içinde kuruluyor (`pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java`, satır 48–53):

```java
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
        IntColumn.PAGES,
        new PageRangesColumn(i18n().tr("Set pages you want to rotate (ex: 2 or 5-23 or 2,5-7,12-)")),
        LongColumn.LAST_MODIFIED);
```

Bu varargs listesi `MultipleSelectionPane` → `SelectionTable`'a geçiyor; `SelectionTable` en başa otomatik olarak `IndexColumn` ekliyor.

## Plan

**1. Değiştirilecek tek dosya:** `pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java`
- `super(...)` çağrısındaki `LongColumn.LAST_MODIFIED` parametresini ve kendisenden önceki virgülü kaldır. Sonuç:
```java
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
        IntColumn.PAGES,
        new PageRangesColumn(i18n().tr("Set pages you want to rotate (ex: 2 or 5-23 or 2,5-7,12-)")));
```
- `LongColumn` import'u **kalacak** çünkü `LongColumn.SIZE` hâlâ kullanılıyor.

**2. Değiştirilmeyecek dosyalar (bilinçli olarak):**
- `LongColumn.java` — `LAST_MODIFIED` sütunu Merge, Extract ve AlternateMix araçlarında da kullanılıyor; enum'ı silmek bu araçları etkilerir. Sadece Rotate'in sütun listesinden çıkarıyoruz.
- i18n dosyaları — gerek yok.
- `RotateSelectionPaneTest.java` — incelendi; sütun sayısı/başlığı ile ilgili bir doğrulama yok, test etkilenmeyecek.

**3. Doğrulama (uygulama aşamasında):**
- `mvn -pl pdfsam-tools/pdfsam-rotate -am test` ile rotate modülünü derleyip mevcut testleri koşturmak.
- İsteğe bağlı manuel kontrol: uygulamayı açıp Rotate aracına PDF ekleyerek tabloda artık `#, Name, Size, Pages, sayfa aralığı` sütunlarının olduğunu, "Modified" sütununun kalktığını görmek.

**Riskler/Notlar:**
- Değişiklik tek satırlık bir parametre kaldırma; workspace kaydetme/geri yükleme mantığı sütunlara bağlı değil, sıralama durumu (`getSortOrder`) her yüklemede zaten temizleniyor. Kırılma riski çok düşük.
- Açık soru: Sütunu **sadece Rotate'den** mi kaldıralım (talimat böyle), yoksa Extract/Merge/AlternateMix gibi diğer araçlardan da mı? Varsayılan planım sadece Rotate.

Plan onaylırsa uygulamayı tek yamayla gerçekleştirip testleri koşturabilirim. Devam etmemi ister misiniz, yoksa kapsamı (diğer araçlar dahil) mı genişletelim?