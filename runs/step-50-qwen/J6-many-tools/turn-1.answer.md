PDFsam'in araçlarındaki dosya seçim tablolarını inceleyip, tüm tablolara dosyanın klasörünü gösteren bir "Folder" sütunu ekleyeceğim. Önce ilgili kodu bulayım.

Şimdi tüm araçların seçim pan'lerini bulup hangi sütunları kullandıklarına bakayım.

Yapı netleşti: Merge, Alternate Mix, Rotate ve Extract araçlarının ortak `MultipleSelectionPane` tabloları var. Şimdi bu tablolara bağımlı testleri ve `FileColumnTest` dosyasını kontrol edeyim.

Testler sütun sayısına bağımlı değil. Bir de `SelectionTable` içine bakıp sütunlarla ilgili ek bir davranış (ör. içerik menüsü, genişlik ayarı) olup olmadığını kontrol edeyim.

`SelectionTable` sütunları kurucudan aldığı için temiz bir yol var: `FileColumn` enum'ına `FOLDER` değeri ekleyip dört aracın pan'ine eklemek. Başka `MultipleSelectionPane` kullanıcısı var mı kontrol edeyim.

Kalan araçlar (split-by-size, backpages vb.) tek dosya seçimi kullanıyor, tablo yok; dolayısıyla kapsamda dört çoklu seçim tablosu var. Bir de i18n yapısına bakayım.

Şimdi değişiklikleri yapıyorum. Önce `FileColumn` enum'ına `FOLDER` sütununu ekliyorum:

Şimdi dört aracın seçim pan'lerine `FileColumn.FOLDER`'ı ekliyorum:

Şimdi `FileColumnTest`'e `FOLDER` sütunu için testler ekliyorum:

Derleme ve testleri çalıştırmadan önce ortamı kontrol edeyim:

`~/.m2/repository` boş — yani bağımlılıklar indirilmemiş. Bilgisayar kuralları gereği internetten indirme yapamayacağım için Maven derlemesini/testlerini çalıştıramam; bunu rapora not edeceğim. Yapabileceğim doğrulamayı statik olarak yapayım: düzenlenen dosyaları son kez okuyup sütun kullanan başka kod var mı kontrol edeyim.

Son olarak `SelectionTable`'ın pano kopyalama gibi sütunlara duyarlı bölümlerini kontrol edeyim:

Tüm değişiklikler tamam. Panoya kopyalama ve çalışma alanı kaydı sütunlardan bağımsız çalıştığı için etkilenmiyor.

## Yapılan değişiklikler

Araçların çoklu dosya seçim tablolarına, dosyanın klasörünü gösteren **"Folder"** sütunu eklendi. Tablo içeren dört araç (Merge, Alternate Mix, Rotate, Extract) güncellendi; diğer araçlar tek dosya seçimi kullandığından tabloları yok.

**1. Yeni sütun tanımı** — `pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/FileColumn.java:105`
- `FileColumn` enum'ına `FOLDER` eklendi: başlık `i18n().tr("Folder")`, hücre değeri dosyanın üst klasörü (`getFile().getParentFile()`), hücre metni klasörün tam yolu, erişilebilirlik metni `Folder: {0}`.
- Sıralama, kolatör tabanlı ve null-güvenli (`Comparator.nullsFirst` — üst klasörü olmayan dosyalar en başa düşer); öntanımlı genişlik 150px.

**2. Araç tabloları** — her pane'de sütun sırası artık `Name, Folder, Size, Pages, …`:
- `pdfsam-tools/pdfsam-merge/.../MergeSelectionPane.java:50`
- `pdfsam-tools/pdfsam-alternate-mix/.../AlternateMixSelectionPane.java:53`
- `pdfsam-tools/pdfsam-rotate/.../RotateSelectionPane.java:49`
- `pdfsam-tools/pdfsam-extract/.../ExtractSelectionPane.java:46`

**3. Testler** — `pdfsam-ui-components/src/test/java/org/pdfsam/ui/components/selection/multiple/FileColumnTest.java`'ya `FOLDER` için observable değer, metin değeri, null durumu ve karşılaştırıcı (null'lar dahil) testleri eklendi.

Notlar:
- "Folder" başlığı henüz çevrilmemiş yeni bir i18n anahtarı; çeviriler Transifex'ten geldiği için `.po` dosyalarına dokunmadım, çeviri gelene kadar İngilizce görünür.
- **Doğrulama durumu:** Maven build/testleri çalıştıramadım — `~/.m2/repository` boş ve bilgisayar kuralları internetten bağımlılık indirmeye izin vermiyor. Bunun yerine statik kontrol yaptım: yeni kod yalnızca dosyada zaten import edilmiş tipleri kullanıyor, `collator::compare` kalıbı `NAME`'tekiyle aynı ve sütun sayısına bağımlı test yok. Bağımlılıklar indirildikten sonra doğrulama için: `mvn -pl pdfsam-ui-components,pdfsam-tools/pdfsam-merge,pdfsam-tools/pdfsam-alternate-mix,pdfsam-tools/pdfsam-rotate,pdfsam-tools/pdfsam-extract -am test`.