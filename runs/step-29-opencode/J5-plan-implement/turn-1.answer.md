## Plan: Rotate aracının dosya tablosundan "Last modified" (Modified) sütununu kaldırma

Araştırma sonucu: Sütun, paylaşılan `LongColumn.LAST_MODIFIED` enum'u (`pdfsam-ui-components\...\selection\multiple\LongColumn.java:85`) üzerinden geliyor ve Rotate bunu `RotateSelectionPane.java:52`'de tabloya ekliyor.

**Yapılacak tek değişiklik:**

1. `pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java`
   - `super(...)` çağrısındaki `LongColumn.LAST_MODIFIED` parametresini ve önceki satırdaki virgülü kaldır (satır 49–52). `LongColumn` import'u kalacak, çünkü `LongColumn.SIZE` hâlâ kullanılıyor.

**Dokunulmayacaklar:**

- `LongColumn.java` → `LAST_MODIFIED` enum değerini Sil, Birleştir, Alternatif Karıştır (Extract, Merge, Alternate Mix) araçları da kullanıyor; onlara dokunma.
- i18n dosyaları → "Modified" çevirileri diğer araçlar için gerekli.

**Doğrulama:**

- `RotateSelectionPaneTest` sütun sayısı hakkında bir varsayım içermiyor; test etkilenmez.
- Rotate modülü testlerini çalıştır: `mvn -pl pdfsam-tools/pdfsam-rotate test` (bağımlı modüller gerekirse `-am` ile).

Toplam etkisi: 1 dosyada küçük bir düzenleme. Onay verirsen uygulayayım.