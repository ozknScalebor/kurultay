Rotate aracı `pdfsam-tools/pdfsam-rotate` altında. Dosya tablosu muhtemelen paylaşılan UI bileşenlerinde. "Last modified" sütununun nerede tanımlandığını arayayım.

`LongColumn.java` içinde "lastModified" geçiyor. Rotate aracının kullandığı tabloyu ve sütun yapısını okuyayım.

`RotateSelectionPane` sütunları `MultipleSelectionPane` süper kurucusuna veriyor. Şimdi `LAST_MODIFIED`'ı başka kimlerin kullandığını ve testleri kontrol edeyim.

Şimdi `RotateSelectionPaneTest` ve `MultipleSelectionPane` kurucusunu inceleyeyim.

Testler sütun yapısını doğruluyor mu diye diğer modüllerin testlerine bakayım (plan için iyi bir kongre örneği olur):

İncelemem tamamlandı; hiçbir şey değiştirmedim. İşte plan:

## Plan: Rotate aracının dosya tablosundan "Last modified" (Modified) sütununu kaldırmak

### Mevcut durum
- Rotate aracının dosya tablosu `RotateSelectionPane` içinde kuruluyor ve sütunlar `MultipleSelectionPane` süper kurucusuna varargs olarak geçiliyor (`pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java:47-53`).
- "Modified" sütunu paylaşılan `LongColumn.LAST_MODIFIED` enum sabitiyle geliyor (`pdfsam-ui-components\...\selection\multiple\LongColumn.java:85`).
- `LAST_MODIFIED`'ı kullanan diğer araçlar: **Alternate Mix, Extract, Merge** → bunlar etkilenecek, dokunulmayacak.

### Yapılacak tek değişiklik
**`RotateSelectionPane.java`** — süper kurucu çağrısından `LongColumn.LAST_MODIFIED` argümanını kaldır:

```java
// Şu an:
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
        IntColumn.PAGES,
        new PageRangesColumn(i18n().tr("Set pages you want to rotate (ex: 2 or 5-23 or 2,5-7,12-)")),
        LongColumn.LAST_MODIFIED);

// Sonrası:
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
        IntColumn.PAGES,
        new PageRangesColumn(i18n().tr("Set pages you want to rotate (ex: 2 or 5-23 or 2,5-7,12-)")));
```

Rotate aracında kalan sütunlar: **Loading, Name, Size, Pages, sayfa aralıkları**.

### Bilinçli olarak yapılmayacaklar
- **`LongColumn` import'u kalacak** — aynı dosyada hâlâ `LongColumn.SIZE` kullanılıyor.
- **`LongColumn.java`'ya dokunulmayacak** — `LAST_MODIFIED` diğer üç araç için geçerli.
- **i18n dosyalarına dokunulmayacak** — "Modified" çevirileri diğer araçlarda da kullanılıyor; po/pot dosyaları zaten otomatik üretiliyor.
- **Test dosyası zorunlu değişiklik yok** — `RotateSelectionPaneTest` sütun listesini doğrulamıyor; kod tabanında hiçbir test `getColumns()` kullanmıyor.

### Opsiyonel (isterseniz eklerim)
`RotateSelectionPaneTest`'e tablo başlıklarında "Modified" bulunmadığını doğrulayan küçük bir test eklenebilir — ancak projede bu kongre yok, mevcut testler davranış odaklı.

### Doğrulama
1. `mvn -pl :pdfsam-rotate test` — rotate modülünün testleri.
2. İsterseniz `mvn -pl :pdfsam-ui-components test` — paylaşılan bileşene dokunulmadığı için gerekmez ama regresyon güvencesi olur.

### Risk değerlendirmesi
Çok düşük: tek dosyada tek satırlık argüman kaldırma; workspace kaydet/geri yükle, sürükle-bırak ve kopyala (duplicate) mantığı sütun sayısına bağlı değil; `MultipleSelectionPane` zaten değişken sayıda sütun kabul ediyor.

Onaylarsanız değişikliği yaparım.