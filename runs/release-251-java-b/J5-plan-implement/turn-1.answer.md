## Finding

Rotate aracının dosya tablosundaki "Last modified" sütunu doğrudan `RotateSelectionPane` kurucusundan geliyor: `pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java:49-52` içinde `MultipleSelectionPane`'e geçirilen sütun vararglarının sonunda `LongColumn.LAST_MODIFIED` var (başlığı `LongColumn.java:85-89`'da i18n anahtarı "Modified").

Kontrol ettiğim bağlı noktalar:
- `LongColumn.LAST_MODIFIED` sabiti **merge, extract ve alternate-mix** panellerince de kullanılıyor (`MergeSelectionPane.java:53`, `ExtractSelectionPane.java:47`, `AlternateMixSelectionPane.java:56`) → enum sabiti ui-components'te kalmalı, yalnızca Rotate'in kurucusundan çıkarılacak.
- Workspace kaydet/geri yükle sütunlara değil satır verilerine dayanıyor (`SelectionTable.saveStateTo`/`restoreStateFrom`, `SelectionTable.java:649-689`; anahtarlar `input.i`, `input.range.i` vb.) → sütun kaldırmanın workspace geriye dönük uyumluluğuna etkisi yok.
- Mevcut `RotateSelectionPaneTest` sütun sayısına/başlıklarına dayanmıyor; kırılacak test yok.

## Goal

Rotate aracının seçim tablosunda "Modified" (son değiştirme) sütunu artık görünmez; diğer araçların tabloları değişmez.

## Steps

1. **`RotateSelectionPane` kurucusu** (pdfsam-tools/pdfsam-rotate): varargs'tan `LongColumn.LAST_MODIFIED` argümanını ve kendisine ait satır sonunu kaldır; sonuç:
   ```java
   super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
           IntColumn.PAGES,
           new PageRangesColumn(i18n().tr("Set pages you want to rotate (ex: 2 or 5-23 or 2,5-7,12-)")));
   ```
   `LongColumn` importu kalmalı (`LongColumn.SIZE` hâlâ kullanılıyor). Kaldırılan sabitin başka kullanıcıları olduğu için ui-components tarafında silinecek bir şey çıkmıyor.
2. **`RotateSelectionPaneTest`** (aynı modül): sütunların gerçekten kaldırıldığını sabitlemek için bir test ekle — `victim.table().getColumns()` başlıklarının `LongColumn.LAST_MODIFIED.getColumnTitle()` değerini **içermediğini** (JUnit `assertFalse`) ve `LongColumn.SIZE.getColumnTitle()` değerini içermeye **devam ettiğini** (`assertTrue`) doğrula. Başlık `getColumnTitle()` üzerinden okunduğu için locale'den bağımsızdır (test ortamında i18n İngilizce fallback).

## Checks

- `mvn --batch-mode --update-snapshots -DskipTests verify` (hızlı tam geçiş)
- Headless UI test komutu: `xvfb-run mvn -Djava.awt.headless=true -Dtestfx.robot=glass -Dtestfx.headless=true -Dprism.order=sw --batch-mode --update-snapshots verify` (rotate modülü testleri dahil)

## Risks and open questions

- Yok. Değişiklik tek noktalı; sütun yalnızca Rotate'te kaldırılıyor, paylaşılan `LongColumn.LAST_MODIFIED` diğer araçlar için korunuyor ve workspace anahtarları sütun yapısına bağlı değil.