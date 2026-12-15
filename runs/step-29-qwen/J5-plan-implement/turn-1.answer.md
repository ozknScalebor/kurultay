Rotate aracının dosya tablosunda "Last modified" sütununun nerede tanımlandığını bulup planı çıkaracağım, henüz değişiklik yapmayacağım.

Sütunu buldum: `RotateSelectionPane` kurucusunda `LongColumn.LAST_MODIFIED` geçiriliyor. Şimdi test dosyasına ve diğer araçların sütun yapılandırmasına bakıyorum.

Plan için `MultipleSelectionPane` kurucu imzasını da doğrulayayım.

İnceleme tamam — henüz hiçbir şey değiştirmedim. Plan aşağıda.

## Bulunanlar

- Rotate aracının dosya tablosu `RotateSelectionPane` kurucusunda tanımlı: `pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java:49-53`
- Sütun sırası: `LoadingColumn`, `FileColumn.NAME`, `LongColumn.SIZE`, `IntColumn.PAGES`, `PageRangesColumn`, `LongColumn.LAST_MODIFIED`
- "Last modified" sütunu paylaşılan `LongColumn.LAST_MODIFIED` sabiti; aynı sütunu merge, extract ve alternate-mix araçları da kullanıyor, bu yüzden `LongColumn` sınıfına dokunulmayacak
- `RotateSelectionPaneTest` sütunlara referans vermiyor; test tarafında zorunlu bir değişiklik yok

## Plan

1. **`RotateSelectionPane.java`** (tek dosyalık değişiklik):
   - Kurucudaki `LongColumn.LAST_MODIFIED` argümanını kaldır → son sütun `PageRangesColumn` olur
   - Artık kullanılmayan `import org.pdfsam.ui.components.selection.multiple.LongColumn;` satırını kaldır
2. **Başka hiçbir yere dokunma**: `LongColumn`, i18n mesajları ve diğer araçların pan'leri aynen kalır
3. **Doğrulama**: `mvn -pl pdfsam-tools/pdfsam-rotate test` ile modülü derleyip testlerini çalıştır (bağımlılıklar yerel depoda yoksa bağımlı indirmeye gerekmemesi için çevrimdışı denenecek; eksik bağımlılık varsa kurulum yapmadan durumu raporlarım)

Onay verirsen uygulamaya geçerim.