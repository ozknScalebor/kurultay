## Goal

Rotate aracının dosya seçim tablosundan **Last modified** sütunu kaldırılır; diğer araçların tabloları ve ortak sütun bileşenleri değişmez.

## Steps

1. **`pdfsam-tools/pdfsam-rotate/src/main/java/org/pdfsam/tools/rotate/RotateSelectionPane.java` — `RotateSelectionPane(String ownerModule)`**
   - Tablo sütunlarını kaydeden `super(...)` çağrısının sonundaki `LongColumn.LAST_MODIFIED` argümanını kaldır.
   - `PageRangesColumn` son sütun olacak şekilde çağrıyı kapat.
   - `LongColumn` importu, `LongColumn.SIZE` kullanılmaya devam ettiği için korunacak.
   - Ortak `LongColumn.LAST_MODIFIED` tanımı silinmeyecek; merge, extract ve alternate-mix araçları ile ortak bileşen testleri hâlâ bu sütunu kullanıyor.

2. **`pdfsam-tools/pdfsam-rotate/src/test/java/org/pdfsam/tools/rotate/RotateSelectionPaneTest.java`**
   - Rotate tablosunun sütun yapılandırmasını doğrulayan bir test ekle.
   - Test, `SelectionTable` tarafından otomatik eklenen `IndexColumn` dahil toplam sütun sayısının **7’den 6’ya** düştüğünü ve sütun başlıkları arasında `LongColumn.LAST_MODIFIED.getColumnTitle()` değerinin bulunmadığını somut olarak doğrulasın.
   - Mevcut sayfa aralığı ve parametre oluşturma testleri değiştirilmeyecek.

## Checks

- Yeni `RotateSelectionPaneTest` sütun testini ve mevcut Rotate testlerini headless JavaFX ayarlarıyla çalıştır:
  ```sh
  xvfb-run mvn -pl pdfsam-tools/pdfsam-rotate -am \
    -Djava.awt.headless=true -Dtestfx.robot=glass -Dtestfx.headless=true \
    -Dprism.order=sw --batch-mode --update-snapshots verify
  ```
- Ardından proje doğrulama komutlarını çalıştır:
  ```sh
  mvn --batch-mode --update-snapshots -DskipTests verify
  xvfb-run mvn -Djava.awt.headless=true -Dtestfx.robot=glass \
    -Dtestfx.headless=true -Dprism.order=sw \
    --batch-mode --update-snapshots verify \
    && mvn --batch-mode --update-snapshots verify
  ```