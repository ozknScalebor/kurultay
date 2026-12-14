Araçların dosya tablolarını ve sütun yapısını inceleyeyim.

Şimdi tabloyu kuran `SelectionTable`'ı ve diğer sütunları, sonra araç panellerini okuyayım.

Şimdi her aracın seçim panelindeki sütun listelerini okuyayım.

Bir dakika — daha önceki hafızamda Rotate'ten LAST_MODIFIED kaldırıldığı kayıtlıydı ama güncel dosyada hâlâ duruyor (çalışma alanı sıfırlanmış, git temiz). Şimdi hangi araçların dosya tablosu olduğunu netleştireyim.

Tablolar yalnızca Merge, Rotate, Extract ve AlternateMix'te var; split/backpages araçları tek dosya seçim alanı kullanıyor (tablo yok). Şimdi testlerde sütun sayısı/beklenti var mı ve i18n'de "Folder" karşılığı var mı bakayım.

Şimdi `SelectionTable`'ın kalan kısmını (panoya kopyalama, çalışma alanı kaydetme — sütun dizinine dayalı bir şey var mı diye) ve `FileColumnTest`'i okuyayım.

Tam resim netleşti. Bir de `FileColumn`'ın proje genelindeki tüm kullanım yerlerini kontrol edeyim:

Yapı netleşti; sadece dört aracın tablosu var (Merge, Rotate, Extract, AlternateMix — split/backpages araçlarında tablo yok, tek dosya alanı var). Şimdi `FileColumn` enum'una `FOLDER` değerini ekliyorum:

Şimdi dört aracın panelinde yeni sütunu `FileColumn.NAME`'in hemen ardına ekliyorum:

Şimdi yeni `FOLDER` sütununun davranışını `FileColumnTest`'e ekliyorum:

Doğrulama yapayım — önce düzenlenen dosyaları ve referansları kontrol ediyorum (bellekteki not: offline Maven derlemesi bu çalışma alanında çalışmıyor, `com.soberlemur:soberlemur-parent:1.0.26` yerel depoda yok):

Düzenlemeler yerinde. Panellerdeki satır kırılımlarını projenin biçimine biraz daha yakın hale getireyim:

Son doğrulama — değişen dosyaları ve sütun sırasına bağlı kod olup olmadığını kontrol ediyorum:

Değişiklik tamam: 6 dosya (5 kaynak + 1 test), sütun sırasına dayalı (`ordinal()`) kod yok. Hafızamdaki eski kayıt (Rotate'ten LAST_MODIFIED kaldırılmıştı) artık güncel değil — çalışma alanı sıfırlandığı için o değişiklik kaybolmuş, dosyada sütun yeniden var. Hafıza kayıtlarını güncelleyeyim:

Klasör sütunu eklendi. Yapılan değişikliklerin özeti:

**Yapılan değişiklikler (6 dosya):**

1. **`pdfsam-ui-components/.../selection/multiple/FileColumn.java`** — Yeni `FOLDER` enum değeri eklendi:
   - Başlık: `i18n().tr("Folder")`
   - Değer: dosyanın üst klasörü (`getParentFile()`), hücrede tam klasör yolu gösterilir
   - Tooltip: klasörün mutlak yolu; erişilebilirlik metni `"Folder: {0}"`
   - Klasör yoluna göre sıralama (Collator), genişlik 200 (Name sütunuyla aynı)

2. **Dört aracın dosya tablosu** — `FileColumn.FOLDER`, `FileColumn.NAME`'in hemen ardına eklendi (sıra: Yükleme, Name, **Folder**, Size, Pages, ..., Modified):
   - `pdfsam-merge/MergeSelectionPane.java`
   - `pdfsam-rotate/RotateSelectionPane.java`
   - `pdfsam-extract/ExtractSelectionPane.java`
   - `pdfsam-alternate-mix/AlternateMixSelectionPane.java`

3. **`FileColumnTest.java`** — FOLDER için 4 yeni test: observable değer (parent döner), null metin, metin değeri, karşılaştırıcı davranışı.

**Notlar:**
- Split, Split by Bookmarks, Split by Size ve Backpages araçlarında tablo yoktur; bunlar `SingleSelectionPane` (tek dosya seçim alanı) kullandığından bu araçlarda sütun eklenebilecek bir tablo bulunmuyor. Tabloya sahip tüm araçlar (4 tanesi) güncellendi.
- Önceki oturumda Rotate tablosundan yapılan "Last modified" kaldırma değişikliği çalışma alanı sıfırlandığı için kaybolmuş; `LAST_MODIFIED` şu anda dört tabloda da duruyor (istek üzerine yeniden kaldırabilirim).
- "Folder" çevirisi henüz i18n kaynaklarında yok; çeviri paketleri gelene kadar sütun başlığı İngilizce "Folder" gösterir (diğer sütunlarla aynı mekanizma).

**Doğrulama:** Bu çalışma alanında offline Maven derlemesi çalışmıyor (`com.soberlemur:soberlemur-parent:1.0.26` yerel depoda yok, bilgisayar kuralları gereği indirilemez); bu yüzden derleme/test çalıştırılamadı. Bunun yerine kod okuma ve grep ile doğruladım: sütun sırasına dayalı (`ordinal()`) kod yok, tablo testlerinde sütun sayısı varsayımı yok, `FileColumn.FOLDER` referansları dört panelde ve testte yerinde.