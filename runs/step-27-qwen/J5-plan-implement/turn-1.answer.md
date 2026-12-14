Önce Rotate aracının dosya tablosunun ve "Last modified" sütununun kodda nerede tanımlandığını araştıracağım (salt okuma), sonra planı sunacağım.

"Last modified" sütunu paylaşılan `pdfsam-ui-components` modülünde duruyor gibi. Şimdi sütunun ve tablonun nasıl oluşturulduğuna, Rotate'in bunu nasıl kullandığına bakıyorum.

Sütun, birden fazla aracın paylaştığı bir bileşende. Şimdi `LongColumn.LAST_MODIFIED`'ı kimin kullandığını ve Rotate'in seçim tablosunu nasıl kurduğunu inceliyorum.

Netleşti: her araç kendi sütun listesini `MultipleSelectionPane`'in kurucusuna geçiriyor; Rotate ise `LongColumn.LAST_MODIFIED`'ı geçiriyor. Şimdi Rotate'in mevcut testinin neye baktığını kontrol ediyorum.

Rotate testi sütun yapısına dokunmuyor. Son olarak `MultipleSelectionPane` kurucusunun sütunları nasıl aldığını doğrulayayım.

Araştırma tamam. Plan aşağıda — kodda hiçbir değişiklik yapmadım.

## Bulgu

"Last modified" sütunu her araca özel değil; paylaşılan `pdfsam-ui-components` modülünde `LongColumn.LAST_MODIFIED` olarak tanımlı. Her araç, sütun listesini kendi seçim panelinden `MultipleSelectionPane` kurucusuna varargs olarak geçiriyor (`MultipleSelectionPane.java:56`), tablo tam olarak verilen sütunlarla kuruluyor. Rotate'in listesi `RotateSelectionPane.java:49-53` içinde:

```
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
        IntColumn.PAGES,
        new PageRangesColumn(i18n().tr("Set pages you want to rotate (ex: 2 or 5-23 or 2,5-7,12-)")),
        LongColumn.LAST_MODIFIED);
```

## Plan (yalnızca Rotate etkilenir)

1. **Tek kod değişikliği:** `pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java` içindeki `super(...)` çağrısından `LongColumn.LAST_MODIFIED` bağımsız değişkenini kaldır. `LongColumn` import'u kalır çünkü `LongColumn.SIZE` hâlâ kullanılıyor.
2. **Paylaşılan bileşene dokunma:** `LongColumn.LAST_MODIFIED` enum değeri kalır — AlternateMix, Merge ve Extract panelleri hâlâ kullanıyor. i18n ("Modified" dizgesi paylaşılan `LongColumn` içinde) değişmez.
3. **Test:** `RotateSelectionPaneTest` sütun yapısına veya sayısına dair bir iddia içermiyor; sütunu kaldırmak bu testleri etkilemez, test değişikliği gerekmez.
4. **Doğrulama:** Bu bilgisayarda çevrimdışı Maven derlemesi çalışmıyor (`com.soberlemur:soberlemur-parent:1.0.26` yerel depoda yok, indirilemiyor). Bunun yerine:
   - Rotate modülünde `LAST_MODIFIED` referansının kalmadığını grep ile doğrula.
   - Diğer araçların (`AlternateMixSelectionPane`, `MergeSelectionPane`, `ExtractSelectionPane`) `LongColumn.LAST_MODIFIED` kullanımının bozulmadığını kontrol et.
   - Kullanıcı tarafında derleme mümkün olursa: `mvn -pl pdfsam-tools/pdfsam-rotate test`.

## Not

Aynı sütun AlternateMix, Merge ve Extract araçlarının tablolarında da var. İstersen oradan da kaldırılabilir (her birinde aynı tek satırlık değişiklik); ama istek Rotate ile sınırlıysa plan yukarıdaki gibi sadece 1 dosyayı değiştirir.

Onay verirsen uygularım.