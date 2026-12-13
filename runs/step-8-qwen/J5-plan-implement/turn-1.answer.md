Plan için önce Rotate aracının dosya tablosunun ve "Last modified" sütununun kodda nerede tanımlandığını inceliyorum; henüz hiçbir değişiklik yapmayacağım.

İki kritik dosya buldum: `LongColumn.java` ("Last modified" sütunu muhtemelen burada) ve `RotateSelectionPane.java`. Şimdi ikisini okuyorum.

Kritik nokta bulundu: `RotateSelectionPane` kurucusunda sütunlar listeleniyor ve en sonda `LongColumn.LAST_MODIFIED` var. Şimdi `MultipleSelectionPane` kurucusunu ve Rotate aracının mevcut testini kontrol ediyorum; ayrıca `LAST_MODIFIED`'ı kullanan diğer araçlara da bakıyorum (plan sadece Rotate'i etkilemeli).

`LAST_MODIFIED` yalnızca Rotate, Merge, Alternate Mix ve Extract araçlarının seçim panlerinde kullanılıyor — plan sadece Rotate'e dokunacak. Son olarak `MultipleSelectionPane` kurucusunun imzasını doğruluyorum.

İnceleme tamamlandı. Plan aşağıda; istediğin gibi henüz hiçbir dosyada değişiklik yapmadım.

## Plan: Rotate aracının dosya tablosundan "Last modified" sütununu kaldırma

### Bulgular
- Sütunun kendisi: `LongColumn.LAST_MODIFIED` (`pdfsam-ui-components\src\main\java\org\pdfsam\ui\components\selection\multiple\LongColumn.java:85`, başlık metni `i18n().tr("Modified")`).
- Rotate aracı bu sütunu `RotateSelectionPane` kurucusunda, sütun listesinin son elemanı olarak ekliyor (`pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java:48-52`). Liste `MultipleSelectionPane(String, boolean, boolean, TableColumnProvider<?>...)` kurucusuna varargs olarak geçiliyor (`MultipleSelectionPane.java:56`).
- `LAST_MODIFIED`'ı kullanan diğer araçlar: Merge, Alternate Mix ve Extract → **plan sadece Rotate'e dokunuyor**, ortak `LongColumn` enum'una ve diğer araçlara müdahale gerekmiyor.
- `RotateSelectionPaneTest` sütun sayısı/başlığına dair bir iddia içermiyor, dolayısıyla mevcut testler değişiklikten etkilenmez.

### Değişiklik (tek dosya)
1. `RotateSelectionPane.java` kurucusundaki varargs listesinden `LongColumn.LAST_MODIFIED` çıkarılacak. Sonuç:

```java
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
        IntColumn.PAGES,
        new PageRangesColumn(i18n().tr("Set pages you want to rotate (ex: 2 or 5-23 or 2,5-7,12-)")));
```

(`LongColumn` import'u `LongColumn.SIZE` hâlâ kullandığı için kalacak.)

### Opsiyonel
2. `RotateSelectionPaneTest`'e, tablonun "Modified" başlıklı sütunu içermediğini doğrulayan küçük bir test eklenebilir (regresyon koruması için). İstersen eklerim, istemezsen sadece 1. adım yeterli.

### Doğrulama
- `mvn -pl pdfsam-tools/pdfsam-rotate -am test` ile Rotate modülünün derlenip testlerinin geçtiğini kontrol.
- Manuel görsel kontrol: uygulamayı çalıştırıp Rotate aracındaki tabloda sütunun kalktığını görmek (senin tarafında).

### Risk
Çok düşük — saf bir UI değişikliği; parametre toplama (`apply`) mantığına hiçbir etkisi yok ve sütun enum'u diğer araçlar gereği paylaşımlı halde kalıyor.

Onay verirsen 1. (ve istersen 2.) adımı uygulayıp testleri çalıştırırım.