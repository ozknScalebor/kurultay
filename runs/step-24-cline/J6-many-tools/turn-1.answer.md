Şimdi projeye daha detaylı bakıyorum. Sürükleyip bırakılan PDF dosyalarının listelendiği tablolar `pdfsam-ui-components` içindeki `SelectionTable`/`SelectionTableColumn` altyapısıyla kuruluyor ve her araç kendi sütun listesini tanımlıyor. Tüm araç modüllerini ve ilgili sütun sınıflarını okuyayım:

Şimdi her aracın seçim bölmesini inceleyeyim — hangi araçlar tablo (multiple selection) kullanıyor, hangileri tek dosya seçimi kullanıyor:

Yapı netleşti. 4 araç (Merge, Alternate Mix, Extract, Rotate) çoklu dosya tablosu (`MultipleSelectionPane`) kullanıyor; diğer 4 araç (backpages, simple-split, split-by-bookmarks, split-by-size) tek dosya seçim alanı kullanıyor, yani tabloları yok. Şimdi ilgili dosyaları ve i18n yapısını okuyayım:

Şimdi i18n yapısını ve proje oluşturma komutlarını kontrol edeyim:

Plan netleşti. Uygulamadan önce tablonun sütunlarla ilgili başka davranışları (workspace kayıt/geri yükleme, testlerdeki sütun sayısı varsayımları) olup olmadığını kontrol edeyim:

İhtiyacım olan tüm bağlam toplandı. Şimdi `TooltippedTableCell` sınıfını (hücre fabrikası deseni için), i18n `tr.po` yapısını ve derleme ortamını kontrol edeyim:

İ18n yapısı anlaşıldı. Şimdi Maven ve pom ayarlarını doğrulayayım:

Önemli bir detay: proje Java 25 ile derleniyor (`<release>25</release>`), ortamda ise Java 17 var. Başka JDK sürümleri yüklü mü diye kontrol edeyim:

JDK 25 mevcut: `C:\hostedtoolcache\windows\Java_Temurin-Hotspot_jdk\25.0.5-100000002.0\x64`. Şimdi `tr.po` dosyasının ilgili bölgesini ve kodlamasını kontrol edeyim:

Tüm bağlam hazır. Şimdi planımı uyguluyorum:

**Plan:**
1. `FileColumn.java` (pdfsam-ui-components) → `File` tabanlı yeni `FOLDER` sabiti: başlık `tr("Folder")`, hücre değeri `descriptor().getFile().getParentFile()`, metin = klasörün mutlak yolu, tooltip/erişilebilirlik metni, collator tabanlı karşılaştırıcı (Name sütunuyla aynı desen).
2. Dört tablolu aracın seçim bölmesine (`MergeSelectionPane`, `AlternateMixSelectionPane`, `ExtractSelectionPane`, `RotateSelectionPane`) `FileColumn.FOLDER`'ı `FileColumn.NAME`'in hemen ardına eklemek. (Backpages, Simple Split, Split by Bookmarks ve Split by Size araçlarında tablo yok — bunlar tek dosya seçim alanı kullanıyor; sütun eklenemez.)
3. `FileColumnTest.java` → `FOLDER` için birim testleri.
4. `tr.po` → `msgid "Folder" / msgstr "Klasör"` çeviri girdisi (UTF-8 korunarak, yalnızca istenen dosya).
5. JDK 25 ile `pdfsam-ui-components` testlerini koşturup 4 araç modülünü derlemek.

Yamalar uygulandı, ancak `FileColumn.java`'da enum sabitleri arasındaki virgülü (`},`) doğrulamam gerekiyor:

Tahmin ettiğim gibi 91. satırdaki `}` sonrası virgül eksik. Düzeltiyorum:

Şimdi JDK 25 ile derleyip testleri koşturayım. Önce JDK 25 yolunu doğrulayıp bağımlılık modülleriyle birlikte `pdfsam-ui-components`'i kuralım:

PowerShell `-D` argümanlarını bölmüş; tırnaklayıp yeniden deniyorum:

`pdfsam-i18n` modülü, yerel `msgfmt` aracına bağlı bir antrun adımında takıldı (ortamda gettext araçları yok). Yerel Maven deposinde önceden kurulmış `pdfsam-i18n` artifact'ı var mı bakayım:

Yerel depoda hazır `pdfsam-i18n` artifact'ı var (i18n'in Java kodunu değiştirmedim, yalnızca po dosyasına çeviri girdisi ekledim). Bu yüzden `-am` olmadan doğrudan `pdfsam-ui-components`'i kurup testleri çalıştırabilirim:

Derleme başarılı. Şimdi `FileColumnTest`'i koşturayım:

Çıktı dosyaya alıp ayrıntılı inceleyeyim — PowerShell'in stderr karıştırması sonucu gizliyor olabilir:

Log dosyasını doğrudan okuyayım:

Log, test JVM'i başladıktan hemen sonra kesilmiş. Modülün surefire yapılandırmasına bakayım:

Ana pom'daki surefire yapılandırmasına bakayım:

Ana pom'da surefire `argLine`'ı var (`--enable-preview` + JavaFX `--add-opens`). Log'un tamamını inceleyeyim:

Log "T E S T S" sonrası tamamen kesilmiş. Surefire döküm dosyalarını kontrol edeyim:

Klasör yapısını doğrudan listeleyeyim:

Sonuç raporu oluşmuş. İçeriğini okuyayım:

**FileColumnTest başarılı: 8 test, 0 hata** (4 orijinal + 4 yeni FOLDER testi). Şimdi 4 araç modülünü derleyip seçim bölmesi testlerini koşturayım:

4 araç modülü derlendi. Şimdi dört aracın seçim bölmesi TestFX testlerini koşturayım:

Tüm seçim bölmesi testleri geçti. Son durumu netleştirmek için log'un kuyruğuna bakıp `git diff` ile tüm değişiklikleri doğrulayayım:

Tüm test raporları 4 modülde de geçiyor (raporlar taze). Son olarak tam diff'i inceleyip geçici log dosyalarını temizleyeyim:

Tüm değişiklikler tamamlandı ve doğrulandı. Özet:

## Yapılan Değişiklikler

### 1. Yeni `Folder` sütunu — `pdfsam-ui-components`
**`pdfsam-ui-components\src\main\java\org\pdfsam\ui\components\selection\multiple\FileColumn.java`**
`FileColumn` enum'una `FOLDER` sabiti eklendi (mevcut `NAME` deseniyle birebir aynı yapıda):
- **Başlık:** `i18n().tr("Folder")`
- **Hücre değeri:** `descriptor().getFile().getParentFile()` (dosyanın bulunduğu klasör)
- **Metin:** klasörün mutlak yolu (`getAbsolutePath()`)
- **Tooltip / erişilebilirlik:** "Absolute path of the folder containing the document" ipucu + `Folder: {0}` erişilebilirlik metni (projedeki `TooltippedTableCell` deseni)
- **Sıralama:** `Collator` tabanlı, mutlak yol karşılaştırması (_Name sütunu gibi yerel ayara duyarlı_)
- **Tercih edilen genişlik:** 200 (Name sütunuyla aynı)

### 2. Dört aracın dosya tablosuna eklendi
Sütun, `FileColumn.NAME`'in hemen ardına yerleştirildi:
- `pdfsam-tools\pdfsam-merge\...\MergeSelectionPane.java` (Birleştir)
- `pdfsam-tools\pdfsam-alternate-mix\...\AlternateMixSelectionPane.java` (Dönüşümlü Karıştır)
- `pdfsam-tools\pdfsam-extract\...\ExtractSelectionPane.java` (Ayıkla)
- `pdfsam-tools\pdfsam-rotate\...\RotateSelectionPane.java` (Döndür)

**Not:** Backpages, Simple Split, Split by Bookmarks ve Split by Size araçlarında dosya *tablosu* yok; bunlar tek dosya seçim alanı (`SingleSelectionPane`) kullandığından kendilerine sütun eklenmesi mümkün değildi. Tablosu olan tüm araçlar kapsandı.

### 3. Testler — `FileColumnTest.java`
4 yeni birim testi eklendi (gözlemlenebilir değer, boş metin, metin değeri, karşılaştırıcı).

### 4. Türkçe çeviri — `pdfsam-i18n\po\tr.po`
`Size`/`Modified` bloğunun yanına `msgid "Folder"` → `msgstr "Klasör"` girdisi eklendi (UTF-8 ve dosya yapısı bozulmadan, yalnızca bu girdi). Diğer dillerdeki çeviriler, projenin çeviri akışında (Transifex) sonra tamamlandığında İngilizce fallback gösterir.

## Doğrulama
- **`FileColumnTest`:** 8 test, 0 hata (JDK 25 ile koşturuldu — proje `<release>25</release>` gerektiriyor, ortamda `C:\hostedtoolcache\...\25.0.5` JDK'sı kullanıldı)
- **4 araç modülü:** `test-compile` → `BUILD SUCCESS`
- **Seçim bölmesi TestFX testleri:** `MergeSelectionPaneTest` (5), `AlternateMixSelectionPaneTest` (6), `ExtractSelectionPaneTest` (3), `RotateSelectionPaneTest` (5) — tamamı 0 hatayla geçti; yeni sütun gerçek tablolarda sorunsuz kuruluyor
- `git status` yalnızca amaçlanan 7 dosyayı gösteriyor; geçici derleme logları temizlendi

Sütun, tablo sağ tık menüsündeki "Open Folder" davranışıyla tutarlıdır (aynı `getParentFile()` kaynağı) ve workspace kayıt/geri yükleme mantığı sütunlardan bağımsız olduğu için eski çalışma alanlarıyla uyumludur.