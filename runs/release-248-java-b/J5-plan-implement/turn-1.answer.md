## Plan: Rotate aracının dosya tablosundan "Last modified" sütununu kaldırma

### Bulgular
Rotate aracının seçim tablosunun sütunları tek bir yerde belirlenir: `RotateSelectionPane` kurucusu (`pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java:48-53`) `MultipleSelectionPane` üzerinden `SelectionTable` kurucusuna şu sütun listesini geçirir:

```java
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
        IntColumn.PAGES,
        new PageRangesColumn(i18n().tr("Set pages you want to rotate (ex: 2 or 5-23 or 2,5-7,12-)")),
        LongColumn.LAST_MODIFIED);
```

`SelectionTable` (`pdfsam-ui-components/.../SelectionTable.java:137-146`) bu sütunları `IndexColumn` sonrası olduğu gibi tabloya ekler; özel bir işlem yok. Rotate modülünde (test dahil, `grep` ile doğrulandı) sütun sayısına veya `LAST_MODIFIED`'a bağımlı başka kod yok; `RotateSelectionPaneTest` yalnızca `apply()` davranışını kontrol eder. Workspace kayıt/geri yükleme sütun yapısına değil satır seçimlerine dayanır — etkilenmez.

### Yapılacak değişiklik
1. `RotateSelectionPane` kurucusunda (satır 49-52) varargs listesinden `LongColumn.LAST_MODIFIED` argümanını sil:
```java
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
        IntColumn.PAGES,
        new PageRangesColumn(i18n().tr("Set pages you want to rotate (ex: 2 or 5-23 or 2,5-7,12-)")));
```
2. `LongColumn.SIZE` kullanılmaya devam ettiği için `LongColumn` import'u kalır; temizlenecek başka bir şey oluşmaz. `LongColumn.LAST_MODIFIED` sabitine başka paneller de ihtiyaç duyabileceğinden `LongColumn` içinde tutulmalıdır.

### Doğrulama
- `mvn --batch-mode --update-snapshots -DskipTests verify` (hızlı derleme)
- `xvfb-run mvn -Djava.awt.headless=true -Dtestfx.robot=glass -Dtestfx.headless=true -Dprism.order=sw --batch-mode --update-snapshots verify` (UI testleri, `RotateSelectionPaneTest` dahil)
- `mvn --batch-mode --update-snapshots verify`

### Riskler
Yok — tek satırlık, yerel bir değişiklik; parametre üretimi ve workspace davranışı etkilenmez.