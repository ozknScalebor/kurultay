İlgili hafızayı ve mevcut tablo yapısını inceleyeyim, sonra değişikliği yapayım.

Dört aracın tablo yapıları netleşti: merge, rotate, alternate-mix ve extract paneleri `MultipleSelectionPane` tabanlı. Split gibi tek dosya kullanan araçlarda tablo olup olmadığını da kontrol edeyim.

Split/by-size/bookmarks gibi araçlar `SingleSelectionPane` (tek dosya alanı) kullanıyor, yani tablo sadece 4 panelde. Şimdi test dosyalarında sütun sayısı/başlık varsayımı var mı diye bakayım.

Yapı netleşti. Planım şu:

1. `FileColumn` enum'una `NAME`'in ardından gösterimi tam klasör yolu olan bir `FOLDER` sütunu eklemek (tooltip + erişilebilirlik metni dahil).
2. Tablolu dört aracın paneline (`merge`, `rotate`, `alternate-mix`, `extract`) `FileColumn.FOLDER`'ı `NAME`'in hemen arkasına eklemek.
3. `FileColumnTest`'e FOLDER testleri eklemek, ardından ilgili modülleri derleyip testleri koşmak.

Şimdi düzenlemeleri yapıyorum:

Düzenlemeler tamam. Doğrulama öncesi araç modüllerindeki test sınıflarına bakayım ve i18n placeholder'ını (hafızadaki bilinen yerel kısıt) yeniden oluşturayım.

Placeholder oluşturuldu. Araç modüllerinde pane başına test var; robot-click flake riskini değerlendirmek için birine hızlıca bakayım.

Bu pane testleri robot-click kullanmıyor (`JavaFxThreadInitializeExtension`), yani flake riski yok. Şimdi beş modülü (`-am` ile bağımlılıkları dahil) derleyip ilgili test sınıflarını koşuyorum:

Hafızadaki bilinen tuzak: `&&` zinciri nedeniyle klasör zaten var olduğu için placeholder dosyası hiç oluşturulmamış (cmd'de `if` gövdesinin içine girmiş). Koşulsuz oluşturup derlemeyi tekrarlıyorum:

Garip bir durum: dosya yine yok ama eski `Messages_he.properties` duruyor (bugünkü önceki başarılı derlemeden kalma). Mutlak yollarla dosyayı kesin oluşturup eski `he` kalıntısını da temizleyeyim:

`IW-CREATED` doğrulandı. Derleme ve testleri tekrar çalıştırıyorum:

Hata bendeki testin kendisinde: karşılaştırıcı sütun değeri olarak aldığı `File`'ları (tabloda bu zaten klasördür) kıyaslıyor; ben teste kaynak dosyaları vermişim. Testi karşılaştırıcının gerçek sözleşmesine (klasör `File`'ları) göre düzeltiyorum:

Hafızanın öngördüğü gibi, önceki çalıştırma `pdfsam-i18n`'i geçtiği için placeholder yine tüketildi. Yeniden oluşturup testleri tekrar koşuyorum:

Build başarılı (Exit Code 0) — beş test sınıfının tamamı geçti. Son durumunu doğrulamak için git özetine bakıp hafızayı güncelleyeyim:

Tamamlandı. Tüm tablolu araçların dosya tablolarına **Folder** sütunu eklendi ve testler geçti.

## Yapılan değişiklikler

**1. Yeni sütun tanımı** — `pdfsam-ui-components\src\main\java\org\pdfsam\ui\components\selection\multiple\FileColumn.java`
- `NAME`'in ardından `FOLDER` sabiti eklendi: hücre değeri `file.getParentFile()`, metni ve tooltip'i klasörün tam yolu, erişilebilirlik metni `Folder: {0}`, `prefWidth` 200.
- Sıralama, `Collator` tabanlı ve `Comparator.nullsFirst` ile null-güvenli (göreli/kök yollarda `getParentFile()` null olabilir).

**2. Dört tablolu araca eklendi** (her panelde `FileColumn.NAME`'in hemen ardına):
- `MergeSelectionPane.java` — merge (önceki boyut/tarih kaldırma değişiklikleriniz korunarak)
- `RotateSelectionPane.java` — rotate (aynı şekilde korundu)
- `AlternateMixSelectionPane.java` — alternate mix
- `ExtractSelectionPane.java` — extract
- Split / by-size / by-bookmarks / backpages araçları `SingleSelectionPane` (tek dosya alanı) kullandığından tabloları yok; etkilenmediler.

**3. Testler** — `FileColumnTest.java`'ya 4 yeni test (`getObservableValueFolder`, `getFolderNullTextValue`, `getFolderTextValue`, `folderComparator`).

## Doğrulama

```
mvn -q -P "!ci-javafx-provided" -pl pdfsam-ui-components,pdfsam-tools/pdfsam-merge,pdfsam-tools/pdfsam-rotate,pdfsam-tools/pdfsam-extract,pdfsam-tools/pdfsam-alternate-mix -am -Dtest=FileColumnTest,MergeSelectionPaneTest,RotateSelectionPaneTest,ExtractSelectionPaneTest,AlternateMixSelectionPaneTest -Dsurefire.failIfNoSpecifiedTests=false test
```

**Exit Code 0** — beş modül derlendi, `FileColumnTest` (8 test) ve dört aracın `*SelectionPaneTest`'lerinin tamamı geçti. İlk koşuda kendi yazdığım `folderComparator` testi hata verdi (karşılaştırıcıya tablodaki klasör `File`'ı yerine kaynak dosyayı vermişim); test karşılaştırıcının gerçek sözleşmesine göre düzeltildi. Bildiğiniz gibi `pdfsam-i18n` placeholder'ı her derlemede tüketildiği için her koşudan önce yeniden oluşturuldu.

Not: "Folder" başlığı `.po` çeviri dosyalarına eklenmedi — gettext fallback sayesinde çevirisi olmayan dillerde İngilizce "Folder" görünür; isterseniz çevirileri de ekleyebilirim.