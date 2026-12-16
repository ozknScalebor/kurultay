Rotate aracının dosya tablosunun yapısını inceleyip planı hazırlayacağım — önce sadece okuma yapacağım, hiçbir şeyi değiştirmeden.

İlgili kod `RotateSelectionPane.java` içinde. Şimdi o dosyayı ve tablo/kolon altyapısını okuyorum.

Tablo yapısını anladım. Şimdi rotate aracına özel testler ve başka kullanım yerleri var mı kontrol ediyorum.

Test dosyasında kolonla ilgili bir iddia (assertion) var mı bakıyorum.

İnceleme tamam. Kod yapısını netleştirdim; işte plan:

## Bulgular

Rotate aracının dosya tablosu `RotateSelectionPane` kurucusunda tanımlanıyor
(`pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java:48-53`):

```java
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
        IntColumn.PAGES,
        new PageRangesColumn(...),
        LongColumn.LAST_MODIFIED);
```

- "Last modified" sütunu paylaşılan `LongColumn.LAST_MODIFIED` enum sabitinden geliyor
  (`pdfsam-ui-components\...\selection\multiple\LongColumn.java:85`, başlığı i18n'de "Modified").
- Aynı kolonu **merge, extract ve alternatemix** araçları da kullanıyor — o yüzden enum sabitine
  dokunmamak, sadece rotate'in kurucu çağrısından çıkarmak gerekiyor.
- `RotateSelectionPaneTest` kolon sayısı veya sütun başlığına dair hiçbir iddia içermiyor; yalnızca
  `apply()` davranışını test ediyor, yani değişiklik testleri bozmaz.
- `LongColumn` import'u kalmalı — hâlâ `LongColumn.SIZE` kullanılıyor.

## Plan (tek dosyalık değişiklik)

1. **`RotateSelectionPane.java`** — kurucudaki kolon listesinden `LongColumn.LAST_MODIFIED`'ı
   sil; sonuç şöyle olur:
   ```java
   super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
           IntColumn.PAGES,
           new PageRangesColumn(i18n().tr("Set pages you want to rotate (ex: 2 or 5-23 or 2,5-7,12-)")));
   ```
2. Başka hiçbir dosyaya dokunma: `LongColumn` sabiti diğer araçlar için olduğu gibi kalır, i18n
   çevirilerine gerek yok, import'a gerek yok.

## Doğrulama

- Bu ortamda Maven derlemesi çalışmıyor (parent POM `com.soberlemur:soberlemur-parent` yerelde yok,
  indirme yasak), bu yüzden değişiklik sonrası doğrulamayı kod okuyarak yapacağım.
- Senin makinende koşacak komut:
  `mvn -pl pdfsam-tools/pdfsam-rotate -am test` — mevcut 5 test kolonlara bağımlı değil,
  geçmeleri beklenir.

Uygulamamı istersen söylemen yeterli.