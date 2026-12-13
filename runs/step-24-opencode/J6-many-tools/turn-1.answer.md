Bu pdfsam projesi; her araç (split, merge, rotate vb.) ortak bir seçim tablosu kullanıyor. İlgili dosyaları inceleyeyim.

Şimdi her aracın tablosuna hangi sütunlarla `SelectionTable` oluşturduğunu bulayım.

Tüm araçların sütun listelerini gördüm. Şimdi diğer araçları (split, split-by-size, split-by-bookmarks vb.) ve farklı türde tablo kullanan panelleri kontrol edeyim.

Araç yapısı netleşti: merge, extract, rotate ve alternate-mix çoklu dosya tablosu kullanıyor; split/split-by-size/split-by-bookmarks/backpages ise tek dosya seçim paneli (tablosuz). Şimdi testleri ve i18n yapısını kontrol edeyim.

i18n gettext (.po) tabanlı; yeni çevrilmemiş dizeler otomatik olarak İngilizce'ye düşer, bu yüzden .po dosyalarına dokunmam gerekmez. `TooltippedTableCell` yardımcısına da bakayım:

Şimdi planımı oluşturup uygulamaya geçiyorum.

`Comparator.nullsLast(collator::compare)` yanlış olur çünkü karşılaştırılan tip `File`; düzeltiyorum:

Şimdi 4 aracın seçim paneline `FileColumn.FOLDER` sütununu ekliyorum:

Şimdi `FileColumnTest`'e FOLDER testlerini ekliyorum:

Maven mevcut. Önce `pdfsam-ui-components` modülünü bağımlılıklarıyla derleyip `FileColumnTest`'i çalıştırıyorum:

`pdfsam-i18n` modülünde daha önceki (benim değişikliğimle ilgisiz) bir antrun adımı hata verdi. Kaynağı ve pom'u kontrol edeyim:

Kaynak .properties dosyaları .po'lardan üretiliyor; artıklı (incremental) derlemede `Messages_iw.properties` zaten taşınmış olduğu için adım düşüyor. `pdfsam-i18n`'i temizleyerek yeniden derleyeceğim:

Clean sonrası da aynı hata — `Messages_iw.properties` bu ortamda hiç üretilmiyor. pom'u tamamen inceleyeyim:

Sadece `Messages_en.properties` üretilmiş; ortamın gettext zinciri diğer po'ları dönüştürmüyor (benim değişikliğimle ilgisiz, önceden varolan bir sorun). Yerel depoda pdfsam-i18n kurulu mu bakayım:

Yerel depoda gerekli jarlar kurulu; `-am` olmadan (deponun i18n antrun sorununa takılmadan) doğrudan modülü derleyip test ediyorum:

`FileColumnTest` 8/8 geçti. Şimdi güncel `pdfsam-ui-components`'ı yerel depoya kurup 4 araç modülünü derliyorum:

Derleme başarılıydı ama jar paketleme, Maven'in varsayılan JDK 17 `jar` aracıyla JDK 25 sınıf dosyalarını okuyamadığı için düştü. Maven'i JDK 25 ile çalıştırıyorum:

4 araç modülü de derlendi. Şimdi `pdfsam-ui-components`ın tüm testlerini çalıştırıyorum:

Tüm modül testleri geçti (191 test, 0 hata). Son olarak 4 araç modülünün testlerini de çalıştırıyorum:

Tamamlandı. Pdfsam'de dosya tablosu olan tüm araçlara (Birleştir, Ayıkla, Döndür, Karışık Birleştir) dosyanın klasörünü gösteren yeni bir **Folder** sütunu eklendi:

- `FileColumn.java:92` – `pdfsam-ui-components`: `FOLDER` sütunu eklendi (başlık "Folder", değer dosyanın üst klasörünün tam yolu, tooltip + erişilebilirlik metni, klasör yoluna göre sıralama)
- `MergeSelectionPane.java`, `ExtractSelectionPane.java`, `RotateSelectionPane.java`, `AlternateMixSelectionPane.java` – `FileColumn.NAME`'den sonra `FileColumn.FOLDER` eklendi
- `FileColumnTest.java` – FOLDER için 4 yeni test

Doğrulama: `pdfsam-ui-components` (191 test) ve 4 araç modülü (38 test) dahil derleme ve testler başarılı. Not: split vb. tek dosya seçim paneli kullandığından tabloları yok; ayrıca `pdfsam-i18n`'in Hebrew-properties antrun adımı bu ortamda zaten düşüyordu (değişikliğimle ilgisiz).