pdfsam projesindeki araçların dosya tablolarını bulup inceleyeceğim, sonra her tabloya "Folder" sütununu ekleyeceğim. Öncelikle ilgili kodu araştırıyorum.

Dosya tabloları `SelectionTableColumn` sağlayıcılarıyla kuruluyor. Şimdi `FileColumn` enum'unu ve tüm araç seçim panellerini okuyorum.

Yapı netleşiyor: `FileColumn` enum'una `FOLDER` değeri ekleyip her aracın seçim paneline dahil etmek gerekiyor. Şimdi arayüzü, diğer sütun örneklerini ve tüm araç panellerini inceliyorum.

Şimdi 4 aracın seçim panellerini, `MultipleSelectionPane`/`SelectionTable` sınıflarını ve testleri okuyorum.

Tüm panellerde desen aynı: `FileColumn.NAME`'den sonra `LongColumn.SIZE` geliyor. Şimdi testleri ve i18n yapısını kontrol ediyorum.

İyi haber: hiçbir test sütun listesini doğrulamıyor, i18n çevirileri dış kaynaklı (Transifex) olduğu için `i18n().tr("Folder")` anahtarı İngilizce'ye kendiliğinden düşüyor. Deseni tamamlamak için `IntColumn`'a bakıyorum.

Desen netleşti. Son bir kontrol: depoda başka çoklu seçim tablosu var mı diye bakıyorum.

Doğrulandı: dosya tablosu olan 4 araç var (merge, rotate, extract, alternate-mix). Şimdi `FileColumn`'a `FOLDER` sütununu ekliyorum.

Şimdi 4 aracın seçim paneline `FileColumn.FOLDER`'ı `Name`'den sonra ekliyorum.

Son olarak `FileColumnTest`'e `FOLDER` sütunu için testler ekliyorum.

Testteki bir karşılaştırma yönünü yanlış yazdım ("/a/sub" ile "/b" karşılaştırması negatif olmalı). Düzeltiyorum.

Değişiklikleri statik olarak doğrulamak için dosyaları tekrar okuyorum.

Kod doğru görünüyor. `SelectionTable`'ın sütunlarla ilgili kalıcı durum kaydetmediğini hızlıca teyit edip `git diff` ile özetleyeceğim.

`SelectionTable`'ın kaydettiği durumun sütunları içerip içermediğini kontrol ediyorum.

Tüm değişiklikler tamamlandı ve statik olarak doğrulandı.

## Yapılan değişiklikler

**1. `FileColumn` enum'una `FOLDER` sütunu eklendi** (`pdfsam-ui-components/.../selection/multiple/FileColumn.java`)
- Başlık: `i18n().tr("Folder")` — mevcut çeviri sistemine uygun; çevirisi olmayan dillerde "Folder" anahtarı kendiliğinden gösterilir
- Hücre değeri: dosyanın üst klasörü (`getFile().getParentFile()`), metin olarak mutlak yol
- Klasör yoluna göre sıralama (Collator tabanlı, `NAME` sütunundaki yaklaşımla tutarlı)
- Diğer sütunlar gibi erişilebilirlik metni: `"Folder: {0}"`, genişlik 150 px

**2. Dosya tablosu olan 4 araca eklendi** — `FileColumn.NAME`'in hemen ardından:
- `MergeSelectionPane` (Birleştir)
- `RotateSelectionPane` (Döndür)
- `ExtractSelectionPane` (Sayfa Çıkart)
- `AlternateMixSelectionPane` (Alternatif Karıştır)

Bölme araçları (split, split-by-bookmarks, split-by-size, backpages) tablo yerine tek dosya seçim alanı kullandığından bunlar kapsam dışı; depoda başka çoklu dosya tablosu yok (tüm kullanımlar `grep` ile tarandı).

**3. `FileColumnTest`'e `FOLDER` testleri eklendi** — observable value, null/metin değeri ve karşılaştırıcı için mevcut test stilinde 4 test.

## Doğrulama durumu

Bu makinede Maven derlemesi çalıştırılamıyor (yerel depoda `com.soberlemur:soberlemur-parent:1.0.26` eksik ve indirme yasaklı), bu yüzden **derleme ve testleri çalıştıramadım**. Bunun yerine statik doğrulama yaptım: importlar mevcut, sütun ekleme `SelectionTable`'ın değişken parametreli yapısıyla uyumlu, hiçbir test sütun listesini sayı/başlık olarak doğrulamıyor, çalışma alanı kayıt/geri yükleme (`saveStateTo`/`restoreStateFrom`) yalnızca satır verilerini sakladığından yeni sütundan etkilenmiyor. Derlemeyi kendi tarafınızda `mvn -pl pdfsam-ui-components,pdfsam-tools/pdfsam-merge,pdfsam-tools/pdfsam-rotate,pdfsam-tools/pdfsam-extract,pdfsam-tools/pdfsam-alternate-mix -am test` ile teyit etmenizi öneririm.