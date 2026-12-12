Dosya tablosu, `MergeSelectionPane` sınıfında tanımlanmış. `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` sütunlarını kaldırmam ve artık kullanılmayan `LongColumn` import'unu temizlemem gerekiyor. Önce modülde başka referans var mı diye kontrol edeyim:

Sadece `MergeSelectionPane.java` içinde. Şimdi düzenlemeleri yapıyorum:

Edit aracı eşleşme bulamıyor — muhtemelen satır sonu/encoding farkı var. Dosyayı kontrol edeyim:

Dosya CRLF satır sonlarına sahip. Edit aracını tek satırlık eşleşmeyle bir kez daha deneyeyim:

Import kaldırıldı. Şimdi constructor'daki sütunları kaldırayım:

Değişiklikleri doğrulayayım:

Boş kalan satırı temizleyeyim (test dosyalarında da bu sütunlara dair referans yok):

Çok satırlı düzenlemeler CRLF nedeniyle başarısız oluyor; PowerShell ile boş satırı kaldırayım:

Dosya temiz. Şimdi modülü derleyerek doğrulayayım:

Çevrimdışı modda parent POM eksik. Çevrimiçi deneyeyim:

Toolchain (JDK 25) bu ortamda kurulu değil, bu yüzden tam derleme yapamıyorum. Değişikliğin tip güvenliğini `MultipleSelectionPane` constructor imzasını kontrol ederek doğrulayayım:

Tamamlandı. Değişiklik doğrulandı — `MultipleSelectionPane` constructor'ı `TableColumnProvider<?>...` (varargs) aldığı için sütunların kaldırılması tamamen tip güvenli.

## Yapılan değişiklikler

**`pdfsam-tools/pdfsam-merge/src/main/java/org/pdfsam/tools/merge/MergeSelectionPane.java`** (tek dosya):

1. **`LongColumn.SIZE` kaldırıldı** — tablo artık doğrudan `FileColumn.NAME`'den `IntColumn.PAGES`'a geçiyor
2. **`LongColumn.LAST_MODIFIED` kaldırıldı** — tablodaki son sütun artık `SelectedPagesColumn`
3. **Kullanılmayan `LongColumn` import'u temizlendi** ve boş satır düzeltildi

Değişiklik sonrası constructor:

```java
public MergeSelectionPane(String ownerModule) {
    super(ownerModule, true, true, new LoadingColumn(ownerModule), FileColumn.NAME,
            IntColumn.PAGES, new PageRangesColumn(
                    i18n().tr("Double click to set pages you want to merge (ex: 2 or 5-23 or 2,5-7,12-)")),
            new SelectedPagesColumn());
    this.showTotalPagesLabel();
}
```

Merge aracının dosya tablosunda artık şu sütunlar var: **Yükleme göstergesi, Name, Pages, Page ranges, Selected pages** — Size ve Last modified kaldırıldı. Test dosyalarında bu sütunlara dair referans olmadığını da doğruladım.

Not: Bu ortamda JDK 25 toolchain kurulu olmadığından `mvn compile` çalıştırılamadı (proje `maven-toolchains-plugin` ile JDK 25 istiyor), ancak değişiklik varargs imzasıyla karşılaştırılarak birebir doğrulandı.