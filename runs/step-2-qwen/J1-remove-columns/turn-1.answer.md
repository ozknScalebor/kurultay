Merge aracının dosya tablosunu bulup ilgili sütunları kaldıracağım. Önce ilgili kodu arayayım.

Merge panesini buldum. Şimdi dosyayı ve Size sütununun tanımını inceleyeyim.

Sütunlar `MergeSelectionPane` kurucusunda tanımlı: `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED`. İlgili testleri de kontrol edeyim.

Testler bu sütunlara doğrudan başvurmuyor. Şimdi düzenlemeyi yapayım.

Değişikliği doğrulamak için dosyanın güncel haline bakıp merge modülünü derleyeyim.

Maven JDK 25 toolchain istiyor ama bulunamıyor. Sistemdeki JDK'ları kontrol edeyim.

Sadece JDK 17 kurulu; proje JDK 25 istiyor. Pom'daki ayarı ve başka JDK var mı diye bakayım.

Proje JDK 25 istiyor, makinede yalnızca JDK 17 var; tam derleme mümkün değil. Değişikliği tek dosya üzerinden `javac` ile doğrulamayı deneyeyim — önce yerel Maven deposunda bağımlılıklar var mı bakayım.

Değişiklik tamamlandı. Özet:

## Yapılan değişiklik

**`pdfsam-tools\pdfsam-merge\src\main\java\org\pdfsam\tools\merge\MergeSelectionPane.java`** — Merge aracının dosya seçim tablosundan iki sütun kaldırıldı:

- `LongColumn.SIZE` (Size sütunu) kaldırıldı
- `LongColumn.LAST_MODIFIED` (Last modified sütunu) kaldırıldı
- Artık kullanılmayan `import org.pdfsam.ui.components.selection.multiple.LongColumn;` satırı silindi

Tablonun kalan sütunları: **Loading, Name, Pages, Page ranges (çift tıkla seçim), Selected pages**. `pdfsam-merge` modülündeki testler bu sütunlara doğrudan başvurmadığı için test tarafında değişiklik gerekmedi.

## Doğrulama durumu

Maven derlemesini çalıştıramadım — bu ortamda yalnızca **JDK 17** kurulu, ancak proje `pom.xml` içinde `<release>25</release>` ile **JDK 25** istiyor (toolchain profili de eşleşmedi). Bu yüzden `mvn compile` adımı başarısız oldu. Değişiklik, varargs sütun listesinden iki eleman çıkarıp kullanılmayan import'u silmekten ibaret olduğundan derleme riski düşük; ancak JDK 25 kurulu bir ortamda `mvn -pl pdfsam-tools/pdfsam-merge -am compile` ile teyit etmenizi öneririm.

Not: Extract, Rotate ve Alternate Mix araçları hâlâ `LongColumn.LAST_MODIFIED` sütununu kullanıyor — sadece Merge için istediğinizi varsaydım; oralarda da isterseniz söylemeniz yeterli.