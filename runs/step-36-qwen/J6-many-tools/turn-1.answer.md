pdfsam'daki araç dosya tablolarını (selection pane'ler) inceleyip Folder sütununu nereye ekleyeceğimi araştırıyorum.

Ana dosyaları okuyorum: `SelectionTable`, `SelectionTableColumn`, `SelectionTableRowData` ve `FileColumn`.

Şimdi satır veri modelini ve mevcut sütunları inceleyeceğim.

Şimdi her aracın seçim panesinin hangi sütunlarla tablo oluşturduğuna bakıyorum.

Yapı netleşti: tablolu dört araç (merge, rotate, extract, alternate-mix) sütunları `MultipleSelectionPane` üzerinden `SelectionTable`'a geçiriyor. Kalan kısmı ve sütun testlerini inceliyorum.

Deseni tam anladım. Şimdi testlerin bu sütunlara dair varsayımlarını kontrol ediyorum.

Sütun sayısına dair test varsayımı yok. Tüm kullanım noktalarını teyit için `MultipleSelectionPane` ve `SelectionTable` kurucularını arıyorum.

Teyit tamam: dosya gösteren tablolar yalnızca `SelectionTable` (merge, rotate, extract, alternate-mix panelleri). Planım:

1. `FileColumn` enum'una `FOLDER` değeri eklemek (klasör yolu, tooltip, doğal sıralama),
2. Dört aracın seçim panesinde `FileColumn.NAME`'in hemen ardına eklemek,
3. `FileColumnTest`'e yeni sütun için test eklemek.

Şimdi dört aracın seçim panesine `FileColumn.FOLDER`'ı ekliyorum.

Şimdi `FileColumnTest`'e `FOLDER` sütunu için testleri ekliyorum.

Değişiklikleri doğruluyorum — enum'un kalan kullanım noktalarında (ör. kapsamlı `switch`) yeni sabiti kıran bir şey var mı bakıyorum.

Son bir kontrol: projede biçim denetimi (spotless vs.) var mı — satır sonları biçim kontrolünü kırmasın diye pom'u bakıyorum.

Tamamlandı. Özet:

## Yapılan değişiklik

pdfsam'da dosya tablosu olan tüm araçlar (merge, rotate, extract, alternate-mix) aynı `SelectionTable` altyapısını kullanıyor. Bu tablolara `Name` sütununun hemen ardına **`Folder`** sütunu ekledim:

**1. Yeni sütun tanımı** — `pdfsam-ui-components\...\selection\multiple\FileColumn.java`
- `FileColumn` enum'una `FOLDER` değeri eklendi: değeri `descriptor().getFile().getParentFile()`, hücre metni klasörün tam yolu, üzerine gelince tooltip, ekran okuyucular için `Folder: {0}` accessible text, genişlik 150, başlığa tıklayınca klasör yoluna göre doğal (Collator) sıralama — null yol güvenli.

**2. Dört aracın tablosuna eklendi** (hepsi `FileColumn.NAME`'in hemen ardına):
- `pdfsam-tools\pdfsam-merge\...\MergeSelectionPane.java`
- `pdfsam-tools\pdfsam-rotate\...\RotateSelectionPane.java`
- `pdfsam-tools\pdfsam-extract\...\ExtractSelectionPane.java`
- `pdfsam-tools\pdfsam-alternate-mix\...\AlternateMixSelectionPane.java`

Tek dosya seçen araçların (split, split-by-size, split-by-bookmarks, unpack, metadata) tablosu yok — `SingleSelectionPane` kullanıyorlar; dosya tablosu olan dört aracın tamamı kapsandı.

**3. Testler** — `pdfsam-ui-components\...\FileColumnTest.java`: `FOLDER` için değer üretimi, metin/null metni ve karşılaştırıcı testleri eklendi (projedeki mevcut `NAME` test kalıbını izliyor).

## Doğrulama

Bu ortamda Maven derlemesi çalışmıyor (parent POM `com.soberlemur:soberlemur-parent` yerel repoda yok, çevrimdışı indirilemiyor — bilinen kısıt), bu yüzden değişikliği yalnızca kod okuyarak doğruladım: tüm kullanım noktaları tarandı, sütun sayısı varsayımı yapan test yok, kapsamlı `switch` yok. Sizde şunu çalıştırabilirsiniz:

```
mvn -pl pdfsam-ui-components,pdfsam-tools/pdfsam-merge,pdfsam-tools/pdfsam-rotate,pdfsam-tools/pdfsam-extract,pdfsam-tools/pdfsam-alternate-mix -am test
```

Not: `Folder` başlığı `i18n().tr("Folder")` ile çevrilebilir anahtar olarak eklendi; Türkçe çevirisi pdfsam-i18n kaynak paketleri güncellenene dek İngilizce görünür.