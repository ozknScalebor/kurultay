Now let me check the `NumericalSortFilenameComparator` signature from sejda-commons and the existing test:

The local Maven repo is empty, so I can't build or fetch dependencies. Let me check other usages of `NumericalSortFilenameComparator` in the repo to confirm its contract:

Now let me check the SelectionTableTest to see how columns are asserted, since adding a column may affect it:

The test doesn't assert column counts, so it won't break. Let me check the i18n module for translation handling of column titles:

Translations are managed in `.po` files externally; a missing msgid falls back to English, so I'll leave those untouched. Now implementing — first the new `FOLDER` column in `FileColumn`:

Now add `FileColumn.FOLDER` to all four tool selection panes:

Now add tests for the new column in `FileColumnTest`:

Let me verify the final state of the modified files:

All changes are in place. Let me review the full diff to double-check syntax:

The diff looks correct (the diff algorithm aligned the identical comparator blocks, but the file content I read at lines 80–142 confirms `NAME` and `FOLDER` are separate, complete enum values). Let me check whether a build is possible offline:

Maven and JDK 17 exist, but the local repository is empty. Let me confirm an offline build can't resolve dependencies (no internet downloads allowed):

Build can't run: parent POM `com.soberlemur:soberlemur-parent:1.0.26` isn't in the local Maven repo and fetching it needs internet, which I don't use. Let me clean up the temp dir from my earlier check:

Tamamlandı. Çoklu dosya tablosu olan tüm araçlara (Birleştir, Ayıkla, Döndür, Sırayla Karıştır) klasör sütunu eklendi:

- `FileColumn.java:92` – `pdfsam-ui-components` içinde `FOLDER` adında yeni sütun tanımı: dosyanın bulunduğu klasörün tam yolunu gösterir, araç ipucu (tooltip) ve erişilebilirlik metni içerir, sayısal sıralama destekli bir karşılaştırıcı ile klasöre göre sıralanabilir.
- 4 aracın seçim bölmesinde `FileColumn.NAME`'in hemen ardına `FileColumn.FOLDER` eklendi: `MergeSelectionPane.java:50`, `ExtractSelectionPane.java:46`, `RotateSelectionPane.java:49`, `AlternateMixSelectionPane.java:53`.
- `FileColumnTest.java` içine yeni sütun için 4 test eklendi.

Notlar:
- Bölme araçları (Split) çoklu dosya tablosu kullanmıyor; tek dosya seçim bölmesi vardır, bu yüzden onlara dokunulmadı.
- "Folder" başlığının çevirileri `.po` dosyalarında harici olarak yönetiliyor; çeviri girilene kadar İngilizce görünür, o yüzden 55 çeviri dosyasına dokunmadım.
- Derleme/test çalıştırılamadı: yerel Maven deposu boş ve üst POM (`com.soberlemur:soberlemur-parent:1.0.26`) internetten indirilmeyi gerektiriyor. Yaptığım değişiklikler mevcut kod kalıplarını birebir izliyor ve gereken tüm içe aktarmalar dosyalarda zaten var.