Merge aracındaki dosya tablosunu bulmak için ilgili kodu arayacağım.

Buldum: `MergeSelectionPane` tablosunda `LongColumn.SIZE` ve muhtemelen `LastModifiedColumn` var. Dosyayı okuyayım.

`MergeSelectionPane` tablosunda `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` sütunları var. Bu sütunları ve artık kullanılmayacak `LongColumn` importunu kaldırıyorum. Testlerin de bu sütunlara atıf yapıp yapmadığını kontrol edeceğim.

Testler kaldırılan sütunlara atıf yapmıyor. Dosyanın son halini doğrulayıp modülü derlemeye çalışacağım.

Dosya doğru görünüyor. Şimdi derleme ile doğrulayayım.

Offline derleme, yerel depoda olmayan `com.soberlemur:soberlemur-parent:pom:1.0.26` üst POM'unu istiyor; proje talimatları gereği internetten indirme yapmıyorum, bu yüzden derleme doğrulaması yapamıyorum. Değişiklik basit (varargs'tan iki sütun argümanı ve kullanılmayan import kaldırıldı); son olarak test dosyasında sütunlara dair bir kontrol olup olmadığına bakıyorum.

Tamamlandı. Merge aracındaki dosya tablosundan **Size** ve **Last modified** sütunlarını kaldırdım.

**Değişiklik** — `pdfsam-tools\pdfsam-merge\src\main\java\org\pdfsam\tools\merge\MergeSelectionPane.java`:
- Tablo sütunlarından `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` çıkarıldı; kalan sütunlar: Loading, Name, Pages, PageRanges, SelectedPages
- Artık kullanılmayan `LongColumn` importu silindi

**Doğrulama:**
- Modüldeki testler (`MergeSelectionPaneTest`) kaldırılan sütunlara atıf yapmıyor; merge modülünde başka `LongColumn`/`SIZE`/`LAST_MODIFIED` kullanımı yok
- Maven derlemesi çalıştırılamadı: yerel depoda olmayan `com.soberlemur:soberlemur-parent:pom:1.0.26` üst POM'u gerekiyor; internetten indirme yapma talimatı nedeniyle derlemeyi atladım. Değişiklik yalnızca varargs kurucu çağrısından iki argüman ve bir import çıkardığı için derleme açısından düşük riskli; isterseniz bilgisayarınızda `mvn compile` ile doğrulayabilirsiniz.