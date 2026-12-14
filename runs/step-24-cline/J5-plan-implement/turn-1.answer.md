Planı hazırlamadan önce projede döndürme (Rotate) aracının dosya tablosunu ve "Last modified" sütununun nerede tanımlandığını inceliyorum.

Ana dosyayı ve ilgili sütun tanımını okuyorum, ayrıca rotate modülünde test olup olmadığını kontrol ediyorum.

Test dosyasında sütun sayısıyla ilgili bir kontrol olup olmadığını da görmek için `RotateSelectionPaneTest.java` dosyasını okuyorum.

İncelemem tamamlandı; işte değişiklik yapmadan önce onayına sunduğum plan:

## Plan: Döndürme (Rotate) aracının dosya tablosundan "Last modified" (Modified) sütununu kaldırma

### Mevcut durum (bulgular)

- Döndürme aracının dosya tablosu `RotateSelectionPane.java` dosyasında tanımlanıyor:
  `D:\a\_temp\run-work\pdfsam\pdfsam\pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java`
  - Yapıcı metodun 48–53. satırlarında, `super(...)` çağrısına sütunlar sırayla geçiliyor: `LoadingColumn`, `FileColumn.NAME`, `LongColumn.SIZE`, `IntColumn.PAGES`, `PageRangesColumn`, ve en sonda **`LongColumn.LAST_MODIFIED`** (52. satır).
- "Modified" sütununun kendisi paylaşılan bir bileşen: `pdfsam-ui-components\src\main\java\org\pdfsam\ui\components\selection\multiple\LongColumn.java` içindeki `LAST_MODIFIED` enum sabiti (85. satır ve sonrası).
- Bu sütunu kullanan diğer araçlar: **Alternate Mix** (`AlternateMixSelectionPane.java:56`), **Extract** (`ExtractSelectionPane.java:47`), **Merge** (`MergeSelectionPane.java:53`) → yani `LongColumn` tanımına ve i18n çevirilerine kesinlikle dokunulmamalı.
- Rotate modülünde `RotateSelectionPaneTest.java` var; testler sütun sayısına veya `LAST_MODIFIED` sütununa referans vermiyor → sütunun kaldırılması mevcut testleri bozmaz, test değişikliği gerekmiyor.

### Yapılacak değişiklik (tek dosya)

`RotateSelectionPane.java` içindeki yapıcı metoddan `LongColumn.LAST_MODIFIED` argümanı çıkarılacak. Değişiklik sonrası:

```java
public RotateSelectionPane(String ownerModule) {
    super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
            IntColumn.PAGES,
            new PageRangesColumn(i18n().tr("Set pages you want to rotate (ex: 2 or 5-23 or 2,5-7,12-)")));
}
```

Notlar:
- `LongColumn` import'u silinmeyecek, çünkü `LongColumn.SIZE` hâlâ kullanılıyor.
- Dosyanın kodlaması ve satır sonları olduğu gibi korunacak; mevcut girinti/CRLF yapısı bozulmayacak.

### Etki analizi

- Rotate aracının dosya tablosunda "Modified" (Son değiştirme) sütunu görüntülenmez; dosya genişlik payı kalan sütunlara dağılır (bu davranış `SelectionTable`'ın mevcut sütun yönetiminden gelir).
- Kaldırma yalnızca görüntüleme sütununu etkiler; parametre üretimi (`apply`), seçim, sürükle-bırak vb. davranışlar değişmez.
- Diğer araçlar (Merge, Extract, Alternate Mix) ve `LongColumn`/i18n kaynakları etkilenmez.

### Doğrulama adımları

1. `mvn -pl pdfsam-tools/pdfsam-rotate test` ile rotate modülünün derlenip testlerinin geçtiğini kontrol etmek (gerekirse `-am` ile bağımlı modüllerle).
2. Farkı `git diff` ile gözden geçirip yalnızca tek satırlık argümanın silindiğini doğrulamak.

### Risk: düşük

Tek satırlık, yalıtılmış bir değişiklik; mevcut testler sütun yapısına bağımlı değil.

Plan bu kadar. Onaylarsan `RotateSelectionPane.java` dosyasına yukarıdaki değişikliği uygulayıp modül testlerini çalıştırarak doğrularım.