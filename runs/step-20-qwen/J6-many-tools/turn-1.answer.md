Merge ve rotate araçlarında zaten başlatılmış değişiklikleri inceleyip aynı deseni diğer araçlara uygulayacağım. Önce mevcut farkı (git diff) ve araç listesine bakayım.

Farkı anladım: merge aracında SIZE/LAST_MODIFIED, rotate'te LAST_MODIFIED kaldırılmış. Şimdi istek farklı — tüm araçların dosya tablolarına **Folder** sütunu eklemek. Sütun altyapısını (FileColumn, MultipleSelectionPane vb.) inceleyeyim.

Sütun modelini anladım. Şimdi tüm araçlardaki seçim panellerini ve `FileColumn` kullanımlarını bulayım.

4 araç doğrudan göründü; tüm 8 aracı kapsamak için tüm SelectionPane sınıflarını arayayım.

Kesik olan kısmı tamamlayayım — hangi araçlar MultipleSelectionPane kullanıyor, hangileri tek seçim pane'i kullanıyor netleştireyim.

Tablolu araçlar: merge, rotate, alternate-mix, extract. Diğer 4 araç tek seçim pane'i kullanıyor (tablo yok). SelectionTable ve MultipleSelectionPane altyapısını okuyayım.

Şimdi SelectionTable'ı (sütunların tabloda nasıl kullanıldığı, kopyalama/sıralama etkileşimi) ve FileColumnTest'i okuyayım.

SelectionTable altyapısı net. Kopyalama özelliğinin `getTextValue` kullanıp kullanmadığını ve diğer sütunların prefWidth değerlerini kontrol edeyim.

Kopyalama özelliği dosya yollarını yazıyor, sütunlardan bağımsız — sorun yok. Kalan iki pane'i okuyayım.

Tüm panelleri gördüm. Uygulamaya geçmeden önce pom.xml'deki spotless/format ayarlarını kontrol edeyim (satır uzunluğu kuralı var mı).

Şimdi değişiklikleri uyguluyorum. Önce `FileColumn` enum'una `FOLDER` sabitini ekleyeyim:

Şimdi 4 aracın seçim paneline `FileColumn.FOLDER` sütununu NAME'den sonra ekleyeyim:

Pane'ler güncellendi. Şimdi `FileColumnTest`'e FOLDER sütunu için testler ekleyeyim:

Testteki üçüncü karşılaştırma iddiası hatalı — comparator dosyanın tam mutlak yolunu karşılaştırıyor (klasör değil). Düzeltiyorum:

Test dosyalarında sütun sayısı/liste varsayımı olup olmadığını kontrol edeyim:

Testler sütun varsayımı içermiyor. Şimdi bellekteki kayıtlı yerel Maven ayarlarıyla (JDK 25, `-P "!ci-javafx-provided"`, `-Dmaven.antrun.skip=true`) etkilenen modülleri derleyip test edeyim:

Tek bir test başarısız: `SelectionTableToolbarTest.moveUp` — bu benim değişmediğim toolbar sınıfının TestFX tabanlı testi, zamanlama kaynaklı flaky olabilir. Önce kendi eklediğim `FileColumnTest`'i ve o testi izole çalıştırıp doğrulayayım:

Virgülle ayırmam gerekiyormuş:

`FileColumnTest` geçti (13 testin 8'i onun; yalnızca `moveUp` fail). Bu testi inceleyip değişikliğimle ilgisini/neticesini tespit edeyim:

Test, toolbar'ın düğmelerini TestFX ile tıklıyor; `FileColumn` ile hiçbir bağı yok. Yine de kanıtsal olarak doğrulamak için: kendi `FileColumn.java` değişikliğimi geçici stash'e alıp aynı testi temiz kod üzerinde koşacağım (kullanıcının merge/rotate değişikliklerine dokunmadan), sonra geri getireceğim.

Test dosyası da stash'e alınmalı (FOLDER referansları derleme hatası veriyor). Onu da geçici olarak stash'leyip testi koşayım:

Kanıtlandı: `moveUp` hatası temiz kodda da var — bu makinede önceden var olan, değişikliğimle ilgisiz bir TestFX sorunları (muhtemelen tıklama/odak ortam farklılığı). Değişikliklerimi geri yükleyeyim:

Her şey yerli yerinde. Şimdi bilinen önceden var olan `moveUp` hatasını yoksayarak (`-Dmaven.test.failure.ignore=true`) tüm modüllerin derlenip test edilmesini tamamlayayım:

Merge modülünde de bir fail var: `MergeOptionsPaneTest.validSteps` (blankPageIfOdd true bekleniyor, false gelmiş). Bu da seçim paneliyle ilgisiz, TestFX tıklaması olan bir options-pane testi. Yine de kanıtlamak için merge pane değişikliğimi stash'leyip bu testi temiz kodda koşayım:

Test temiz kodda da aynı şekilde fail — bu da önceden var olan ortam kaynaklı bir TestFX hatası. Ancak `&&` zinciri mvn başarısız olduğundan `git stash pop`'u atladı; stash'i hemen geri yüklemeliyim:

Stash temiz şekilde geri geldi; 6 dosyalık son durum tam. Özet diff'i kontrol edeyim ve bellek dosyalarını güncelleyeyim:

Diff doğru. Bellek dosyalarının gerçek konumunu bulayım:

Bellek dizininde yalnızca MEMORY.md var; katalogdaki konu dosyaları diskte yok (ölü işaretçiler). Güncel ve doğrulanmış bilgiyle yeniden yazayım — bugün kanıtlanan TestFX tuzağı dahil:

Katalog, `project/` alt klasörü kuralını ve güncellenmiş girdileri gösteriyor. Diskteki gerçek durumu kontrol edip dosyalarımı doğru yere taşımam ve çift girdiyi temizlemem gerekiyor:

`project/` altındaki asıl dosya daha zengin içerikli. Güncellemelerimi oraya işleyip kök kopyaları temizleyeyim:

Şimdi kök kopyaları temizleyip testfx belleğini `project/` altına taşıyayım:

Tüm bellek dosyaları artık `project/` altında düzenli. İş tamamlandı.

## Özet

**İstek:** Tüm araçların dosya tablolarına dosyanın klasörünü gösteren yeni bir **Folder** sütunu eklemek.

### Yapılan değişiklikler (çalışma ağacında, commit'lenmemiş)

| Dosya | Değişiklik |
|---|---|
| `pdfsam-ui-components/.../FileColumn.java` | Yeni `FOLDER` sabiti: başlık `i18n().tr("Folder")`, hücre değeri dosyanın üst klasörü, metin/tooltip/erişilebilirlik metni klasörün mutlak yolu, genişlik 200, Collator tabanlı yol sıralaması |
| `MergeSelectionPane.java` | `FileColumn.FOLDER` eklendi (NAME'den sonra) |
| `RotateSelectionPane.java` | Aynı ekleme |
| `AlternateMixSelectionPane.java` | Aynı ekleme |
| `ExtractSelectionPane.java` | Aynı ekleme |
| `FileColumnTest.java` | FOLDER için 4 yeni test (observable value, metin, comparator) |

Dosya tablosu yalnızca bu 4 araçta var; simple-split, split-by-bookmarks, split-by-size ve backpages tek seçim pane'i kullandığından (tablo yok) onlara ekleme yapılmadı.

### Doğrulama (bellekteki yerel Maven ayarlarıyla: JDK 25, `-P "!ci-javafx-provided"`, `-Dmaven.antrun.skip=true`)

- 5 modülün tamamı derlendi; `FileColumnTest` (yeni FOLDER testleriyle) geçti; rotate/alternate-mix/extract test takımları tamamen geçti.
- 2 test hatası değişikliğimden **önce var olan** ortam sorunları olarak kanıtlandı: değişiklikler geçici stash'e alınıp temiz kodda aynı hatalar yeniden üretildi (`SelectionTableToolbarTest.moveUp`, `MergeOptionsPaneTest.validSteps` — TestFX robot tıklamaları bu ortamda başarısız oluyor). Stash'ler temiz şekilde geri yüklendi; çalışma ağacında tam 6 değişmiş dosya var, artık stash yok.
- Bu iki bilinen hatayı ve bugünkü 5 modüllük yeniden doğrulamayı belleğe kaydettim; "rotate Last modified kaldırma" planı belleği uygulanmış olarak işaretli.