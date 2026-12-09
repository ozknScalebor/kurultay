## Plan: Rotate aracının dosya tablosundan "Last modified" sütununu kaldırma

### Bulgu
"Last modified" sütunu, `RotateSelectionPane` kurucusunun üst sınıfa (`MultipleSelectionPane`) ilettiği sütun listesinden geliyor:

`pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java:48-53`
```java
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
        IntColumn.PAGES,
        new PageRangesColumn(i18n().tr("Set pages you want to rotate (ex: 2 or 5-23 or 2,5-7,12-)")),
        LongColumn.LAST_MODIFIED);
```

`LongColumn.LAST_MODIFIED` (`pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/LongColumn.java:85`), başlığı `i18n().tr("Modified")` olan sütundur. Alternatemix, extract ve merge panelleri aynı sabiti kullanıyor; dolayısıyla ui-components tarafında bir değişiklik gerekmiyor. Rotate modülünde sütunlara başka referans yok; `apply()` mantığı ve workspace kayıt/geri yükleme sütun sayısına bağlı değil, `RotateSelectionPaneTest` de sütun listesini doğrulamıyor.

### Hedef
Rotate aracının seçim tablosunda "Modified" sütunu görünmez; diğer araçların tabloları ve `LongColumn` tanımı değişmez.

### Adımlar
1. `pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java` — `RotateSelectionPane(String ownerModule)` kurucusundaki `super(...)` çağrısından `LongColumn.LAST_MODIFIED` argümanını sil. `LongColumn.SIZE` kullanılmaya devam edeceği için `LongColumn` import'u kalır; değişiklikten başka ölü kod/kullanımsız import oluşmaz.

### Kontroller
- `mvn --batch-mode --update-snapshots -DskipTests verify`
- `xvfb-run mvn -Djava.awt.headless=true -Dtestfx.robot=glass -Dtestfx.headless=true -Dprism.order=sw --batch-mode --update-snapshots verify` — özellikle `RotateSelectionPaneTest` (pane kurucusunu çalıştırır) ve ui-components testleri yeşil kalmalı.

### Riskler
Yok: tek kurucu argümanı kaldırılıyor; `LongColumn.LAST_MODIFIED` diğer üç araç tarafından kullanılmaya devam ettiği için ölü kod oluşmuyor.