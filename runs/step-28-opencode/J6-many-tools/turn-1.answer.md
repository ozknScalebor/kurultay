The picture is clear: the four tools with file tables (merge, extract, rotate, alternate-mix) share the column mechanism in `pdfsam-ui-components`. I'll add a `FOLDER` column to `FileColumn` and enable it in each tool's selection pane.

Tool panes updated. Now add a unit test for the new column and verify the build.

The project requires Java 25 (`<release>25</release>`) but the default JDK is 17. Let me check if a newer JDK is already on the machine before attempting a build.

JDK 25 is available. Let me check the Maven local repository state before building.

The local Maven repository is essentially empty (only 3 top-level entries) — a build would download all dependencies from the internet and write to `~/.m2`, which is off-limits per the instructions. So I'll verify the changes by careful review instead of building, and report the limitation.

Tamamlandı. PDF tabloları olan dört aracın (Birleştir, Ayıkla, Döndür, Alternatif Karıştır) dosya tablolarına "Folder" sütunu eklendi:

- `FileColumn.java` (`pdfsam-ui-components`): `NAME`'in ardından yeni `FOLDER` değeri eklendi — dosyanın bulunduğu klasörün tam yolunu gösterir; ipucu (tooltip) ve erişilebilirlik metni içerir, alfabetik (Collator ile) sıralanır, öntanımlı genişlik 150.
- `MergeSelectionPane.java:50`, `ExtractSelectionPane.java:46`, `RotateSelectionPane.java:49`, `AlternateMixSelectionPane.java:53`: sütun listesine `FileColumn.FOLDER` eklendi (`Name`'in hemen ardına).
- `FileColumnTest.java`: yeni sütun için 4 birim testi eklendi.

Not: Doğrulama derlemesi çalıştırılamadı — Maven ve JDK 25 kurulu, ancak yerel `~/.m2` deposu boş; bağımlılıkların internetten indirilmesi ve `~/.m2`'ye yazılması gerekiyor, bu da bu makine için izin verilen davranış dışı. Değişiklikler mevcut `NAME` sütununun birebir kalıbını izlediği için derleme açısından risk düşük; derlemeyi sizin ortamınızda `mvn test` ile teyit etmenizi öneririm.