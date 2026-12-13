Önce araştırma yapacağım: Rotate aracının dosya tablosunu ve daha önce Merge aracında aynı sütunun nasıl kaldırıldığına bakıp planı hazırlayacağım (şimdilik hiçbir dosyayı değiştirmeyeceğim).

Merge aracında uygulanan deseni gördüm. Şimdi RotateSelectionPane'in mevcut halini okuyayım:

Rotate dosyasının mevcut hali net. Planı tamamlamak için test dosyaları ve biçimlendirme (spotless) kontrolü yapayım:

Test dosyasında bu sütunla ilgili bir bağımlılık olup olmadığını da kontrol edeyim:

Araştırma tamam; hiçbir dosyayı değiştirmedim. İşte plan:

## Plan: Rotate aracının dosya tablosundan "Last modified" sütununu kaldırma

### Bulgular
- Sütun, `RotateSelectionPane`'in `super(...)` çağrısında `LongColumn.LAST_MODIFIED` olarak geçiyor (satır 52).
- Rotatör modülünde `lastModified` geçen tek yer bu; testlerde (`RotateSelectionPaneTest` vb.) `LongColumn` / "Last modified" referansı yok.
- Merge aracında benzer kaldırma bugün yapıldı (`MergeSelectionPane.java`'daki mevcut diff), burada aynı örüntü izlenecek.

### Değişiklik (tek dosya)
`pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java`

Mevcut:
```java
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
        IntColumn.PAGES,
        new PageRangesColumn(i18n().tr("Set pages you want to rotate (ex: 2 or 5-23 or 2,5-7,12-)")),
        LongColumn.LAST_MODIFIED);
```

Yeni:
```java
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
        IntColumn.PAGES,
        new PageRangesColumn(i18n().tr("Set pages you want to rotate (ex: 2 or 5-23 or 2,5-7,12-)")));
```

Dikkat noktası: Bu istekte yalnızca **Last modified** kaldırılıyor; `LongColumn.SIZE` kalıyor, bu yüzden `LongColumn` import'u da yerinde kalıyor (Merge'de import silinmişti çünkü orada her iki kullanım da kalkmıştı). Başıka import veya dosya değişikliği gerekmiyor.

### Doğrulama
- Gerekirse i18n placeholder'ını kontrol et: `pdfsam-i18n\target\classes\org\pdfsam\i18n\Messages_iw.properties` (gettext yok; `clean` sonrası boş dosya gerekli).
- `mvn -q -P "!ci-javafx-provided" -pl pdfsam-tools/pdfsam-rotate -am test`

Onay verirsen bu planı uygulayıp testleri koşturacağım.