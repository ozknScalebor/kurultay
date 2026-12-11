]<]minimax[>[<tool_call>
]<]minimax[>[<finish">]<]minimax[>[<status>completed]<]minimax[>[</status>]<]minimax[>[<summary>T1 – Tüm araçların dosya tablolarına "Folder" sütunu eklendi.

Yapılan değişiklikler:
- `pdfsam-ui-components/src/main/java/org/pdfsam/ui/components/selection/multiple/FileColumn.java`: `FileColumn` enum’una `FOLDER` sabiti eklendi. Sütun başlığı `i18n().tr("Folder")`, hücre değeri dosyanın bulunduğu klasör yolu (`File.getParent()`, üst klasör yoksa boş metin), sıralama `Collator` ile, tercih edilen genişlik 200 px. Okuma tercihi: “Folder” sütunu dosyanın üst klasör yolunu gösterir.
- Dört çoklu dosya tablosu bu sütunu içerecek şekilde güncellendi: `pdfsam-tools/pdfsam-merge/.../MergeSelectionPane.java:50`, `pdfsam-tools/pdfsam-alternate-mix/.../AlternateMixSelectionPane.java:53`, `pdfsam-tools/pdfsam-extract/.../ExtractSelectionPane.java:46`, `pdfsam-tools/pdfsam-rotate/.../RotateSelectionPane.java:49` (sütun sırası: Yükleme, Name, Folder, Size, …).
- Testler: `pdfsam-ui-components/src/test/.../FileColumnTest.java` içine FOLDER için gözlenebilir değer, boş değer, metin değeri (`/folder`) ve karşılaştırıcı testleri eklendi; dört aracın mevcut seçim paneli testlerine `folderColumnIsDisplayed` testleri eklendi; `RotateSelectionPaneTest` sütun sayısı beklentisi 6 → 7 güncellendi (mevcut “Modified sütunu görünmemeli” kontrolü korundu).

Doğrulama durumu:
- `mvn --batch-mode -pl pdfsam-ui-components,pdfsam-tools/pdfsam-merge,pdfsam-tools/pdfsam-alternate-mix,pdfsam-tools/pdfsam-extract,pdfsam-tools/pdfsam-rotate -am test` komutu derleme aşamasına başlamadan, ortam eksikliği nedeniyle durdu: `maven-toolchains-plugin` için JDK 25 eşleşmesi yok (`~/.m2/toolchains.xml` tanımlı değil). Bu, değişikliğimden bağımsız bir ortam sorunudur; kod derlemesi bu nedenle doğrulanamadı.
- Talep edilen `xvfb-run mvn ... verify && mvn ... verify` ile tam doğrulama da aynı toolchain engeli nedeniyle çalıştırılamadı.

Kalan iş:
- JDK 25 toolchain tanımı sağlandıktan sonra hedefli testler ve tam `verify` komutları yeniden çalıştırılmalı; özellikle `Comparator.comparing(FileColumn.FOLDER::getTextValue, collator)` ifadesinin derlenmesi doğrulanmalı.
- "Folder" başlığı için `pdfsam-i18n/po/*.po` çeviri girdileri eklenmedi; `i18n().tr()` fallback davranışı nedeniyle İngilizce "Folder" gösterilir, çeviriler eklenecekse ayrıca güncellenmelidir.]<]minimax[>[</summary>]<]minimax[>[</invoke>
]<]minimax[>[</tool_call>

(step limit reached – 12 steps)