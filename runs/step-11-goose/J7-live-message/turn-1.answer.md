Kurultay talimatlarını aldım (Windows ortamı, Unix araçları yerine Windows araçlarını kullanmalıyım). Görev: **Extract aracındaki dosya tablosundan "Size" sütununu kaldırmak**. Önce proje yapısına bakalım.

`pdfsam-tools/pdfsam-extract` modülü mevcut. Dosya tablosu muhtemelen `pdfsam-ui-components` içindeki ortak bir bileşende ya da extract modülünde. "Size" sütununu arayayım.

Buldum: `ExtractSelectionPane.java` dosyasında tablo sütunları tanımlı. Dosyayı okuyalım.

`LongColumn.SIZE` sütununu kaldırıyorum. `LongColumn` import'u kalabilir çünkü `LAST_MODIFIED` hâlâ `LongColumn` üzerinden kullanılıyor.

Çok satırlı eşleşme CRLF satır sonları nedeniyle tutmadı. Daha küçük, tek satırlık bir parça ile deneyeyim.

Düzenleme tamam. Şimdi dosyayı doğrulayayım ve extract modülünde bu pane'e bağlı testlerin olup olmadığına bakayım.

Sütun kaldırıldı. Şimdi `ExtractSelectionPaneTest.java` testinde SIZE sütununa referans var mı kontrol edeyim.

Test dosyasında SIZE referansı yok — ek değişiklik gerekmiyor. Değişikliği doğrulamak için modülü derlemeyi deneyeyim.

Derleme ortamda JDK 25 toolchain'i gerektiriyor ve mevcut değil (ortam kısıtı, kod sorunu değil). Yine de JDK sürümünü kontrol edip varsa toolchain tanımlayarak doğrulamayı deneyeyim.

Ortamda yalnızca JDK 17 var; proje JDK 25 istiyor, dolayısıyla tam derleme bu ortamda yapılamıyor. Bunun yerine değişikliğin derleme güvenliğini statik olarak doğrulayayım — `MultipleSelectionPane` kurucusunun imzasına bakıyorum.

Kurucu varargs (`TableColumnProvider<?>... columns`) ve en az bir sütun şartı korunuyor (kalan 4 sütun var) — değişiklik derleme açısından güvenli. Son bir kontrol: `LongColumn.SIZE`'ın diğer araçlarda kullanımı devam ediyor mu diye bakayım (enum'dan silmeye gerek olup olmadığını belirlemek için).

✅ Tamamlandı. **Extract aracının dosya tablosundan "Size" sütunu kaldırıldı.**

## Yapılan değişiklik

**`pdfsam-tools/pdfsam-extract/src/main/java/org/pdfsam/tools/extract/ExtractSelectionPane.java`** — tek değişiklik burada:

```java
// Önce
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME, LongColumn.SIZE,
        IntColumn.PAGES, LongColumn.LAST_MODIFIED);

// Sonra
super(ownerModule, false, false, new LoadingColumn(ownerModule), FileColumn.NAME,
        IntColumn.PAGES, LongColumn.LAST_MODIFIED);
```

## Doğrulamalar

- **Kalan sütunlar:** Loading, Name, Pages, Last Modified — tablo boş kalmıyor (`MultipleSelectionPane` kurucusu varargs `TableColumnProvider<?>...` alıyor ve en az bir sütun şartı sağlanıyor).
- **Import durumu:** `LongColumn` import'u bırakıldı; `LongColumn.LAST_MODIFIED` hâlâ kullanıldığı için unused import oluşmadı.
- **Testler:** `ExtractSelectionPaneTest` içinde SIZE referansı yoktu; test dosyalarında değişiklik gerekmedi.
- **Diğer araçlar etkilenmedi:** `LongColumn.SIZE` enum değeri Merge, Rotate, Alternate-Mix araçlarında ve UI bileşen testlerinde kullanılmaya devam ediyor; bu yüzden enum'dan silinmesi gerekmiyor — sadece Extract'in seçim panelinden çıkarıldı.

## Not (ortam kısıtı)

Değişikliği tam derlemeyle doğrulamayı denedim, ancak proje `maven-toolchains-plugin` ile **JDK 25** istiyor; bu makinede yalnızca **JDK 17** kurulu, bu yüzden Maven derlemesi toolchain hatasıyla başlayamıyor (kod kaynaklı değil, ortam kaynaklı bir sınırlama). Değişiklik tek satırlık bir kurucu argümanı kaldırma olduğundan derleme güvenlidir.