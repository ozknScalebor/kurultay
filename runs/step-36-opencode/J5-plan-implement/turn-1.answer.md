Plan hazır, hiçbir değişiklik yapmadım. Durum şu:

## Mevcut durum
Rotate aracının dosya tablosu `pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java:48-53` içinde kuruluyor ve sütunlar `MultipleSelectionPane` kurucusuna tek tek geçiliyor; en sonda `LongColumn.LAST_MODIFIED` var. Bu sütun başlığı `LongColumn.java:88`'de "Modified" olarak çevriliyor.

## Plan

1. **`RotateSelectionPane.java`** (pdfsam-rotate modülü):
   - 52. satırdaki `LongColumn.LAST_MODIFIED` parametresini kurucu çağrısından çıkar (tablo: Loading, Name, Size, Pages, PageRanges ile kalır).
   - 25. satırdaki artık kullanılmayan `import org.pdfsam.ui.components.selection.multiple.LongColumn;` ifadesini sil.

2. **`LongColumn.java`'ya dokunma** — `LAST_MODIFIED` enum'u merge, extract ve alternate-mix araçları tarafından da kullanılıyor; sadece Rotate'den kaldıracağız.

3. **Test kontrolü** — `RotateSelectionPaneTest.java` sütunlara doğrudan erişmiyor; değişiklik testleri kırılmaz, test dosyasında değişiklik gerekmez.

4. **Doğrulama**:
   - `mvn -pl pdfsam-tools/pdfsam-rotate -am test` ile rotate modülü testlerini çalıştır.
   - (Mevcutsa) lint/checkstyle komutu ile kod stilini doğrula.

Onay verirsen uygulamaya geçerim.