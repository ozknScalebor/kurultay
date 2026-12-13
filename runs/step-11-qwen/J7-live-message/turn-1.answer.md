Extract aracının dosya tablosunu bulup Size sütununu kaldıracağım. Önce ilgili kodu arayayım.

Extract aracı `MultipleSelectionPane` kullanıyor. Dosya tablosunun nerede tanımlandığına bakayım.

Tablo sütunları `ExtractSelectionPane` kurucu methodunda tanımlı: `LongColumn.SIZE` kaldırılacak. Önce testi de kontrol edeyim.

Test Size sütununa bağlı değil. Şimdi `LongColumn.SIZE` sütununu kaldırıyorum (`LongColumn.LAST_MODIFIED` kullanıldığı için import kalacak):

Değişikliği derleyerek doğrulayayım:

Kabuk başlatılamadı, tekrar deneyeyim:

Kabul ortamında `cmd.exe` başlatılamadığı için derlemeyi çalıştıramıyorum. Son dosya durumunu kontrol edeyim:

Tamamlandı. **Extract aracının dosya tablosundan Size sütununu kaldırdım.**

## Değişiklik

`pdfsam-tools\pdfsam-extract\src\main\java\org\pdfsam\tools\extract\ExtractSelectionPane.java` — kurucudaki tablo sütun listesinden `LongColumn.SIZE` çıkarıldı:

```java
public ExtractSelectionPane(String ownerModule) {
    super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME,
            IntColumn.PAGES, LongColumn.LAST_MODIFIED);
}
```

Tabloda artık şu sütunlar var: **Name, Pages, Last Modified** (öncesinde loading göstergesi dahil).

## Doğrulama durumu

- `ExtractSelectionPaneTest` Size sütununa bağlı bir test içermiyor; test güncellemesi gerekmedi.
- `LongColumn` import'u `LongColumn.LAST_MODIFIED` için hâlâ kullanımda, kullanılmayan import oluşmadı.
- ⚠️ Derleme doğrulamasını çalıştıramadım: bu ortamda `cmd.exe` başlatılamadığından (`spawn cmd.exe ENOENT`) Maven derlemesi yürütülemedi. Değişiklik varargs listeden tek bir enum sabiti (`LongColumn.SIZE`) kaldırma olup imza değişikliği içermez; isterseniz `mvn -pl pdfsam-tools/pdfsam-extract compile` ile teyit edebilirsiniz.