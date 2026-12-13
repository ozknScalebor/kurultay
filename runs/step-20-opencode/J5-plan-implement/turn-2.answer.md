İlgisiz bir ortam sorunu: `pdfsam-i18n` modülünde antrun eklentisi İbranice dosyayı kopyalayamıyor. Pom'u inceleyeyim.

gettext `dist` hedefi ortamda diğer dilleri üretmemiş (he/iw yok) — değişikliğimle ilgisiz. Yerel repo'da hazır artifact var mı bakayım:

`pdfsam-i18n` ve diğer bağımlılıklar yerel repoda kurulu. Rotate modülünü tek başına derleyip testleri koşuyorum:

Tamamlandı:

1. **`RotateSelectionPane.java`** — `super(...)` çağrısından `LongColumn.LAST_MODIFIED` çıkarıldı; tabloda artık Loading, Name, Size, Pages ve page-range sütunları var.
2. **`RotateSelectionPaneTest.java`** — Tabloda "Modified" başlıklı sütun bulunmadığını doğrulayan `noModifiedColumn` testi eklendi.
3. **Testler** — `mvn -pl pdfsam-tools/pdfsam-rotate test`: `RotateSelectionPaneTest` dahil 6/6 geçti (0 hata).

Not: `mvn -am` ile tam reaktör derlemesi bu ortamda `pdfsam-i18n`'deki gettext/antrun sorunu (İbranice `Messages_iw.properties` üretilmiyor) nedeniyle başarısız; değişikliğimle ilgisiz, diğer araçlar ve `LongColumn.LAST_MODIFIED` enum'u olduğu gibi bırakıldı.