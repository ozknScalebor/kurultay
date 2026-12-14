The tools with file tables (Merge, AlternateMix, Rotate, Extract) use `MultipleSelectionPane` with a column list. Single-file tools use a field, not a table. Let me check the remaining panes and the existing test.

Now I have the full picture. Let me set up a task list and implement.

Now add `FileColumn.FOLDER` after `FileColumn.NAME` in each of the four tool panes:

Now add tests for the new column:

Now let's build. First check the build tooling available:

Offline mode is missing the install plugin. Let me try offline compile and test instead, avoiding any new downloads:

JDK 25 is required by the project's toolchains, but only JDK 17 is installed. Let me check the compiler release level to see if I can at least syntax-check the changed files:

The project requires JDK 25 (toolchain + `--release 25`), which isn't installed, so a full Maven build isn't possible. I'll at least verify the changed files compile standalone with the available JDK 17, using jars from the local Maven cache if present:

No blocked imports. Let me check the parent pom versions and core module deps, then assemble a classpath from the cached jars:

pdfsam-core pulls in persistence and themes. Rather than chase the graph on paper, I'll assemble a classpath from all cached jars that match these artifacts and let javac resolve iteratively:

JavaFX 25.0.5 jars contain Java 23 bytecode (major 67), which JDK 17's javac (max 61) cannot read — so even a standalone compile is impossible here. The missing prerequisites: **JDK 25** (required by the project toolchain) and Maven needs to fetch build plugins (the local repo is incomplete). I'll finish with a careful review of the edits instead:

Now review the four panes and the test file:

All four panes updated. Let me check whether any tests assert on the column sets or on workspace save/restore state:

No test asserts column counts, and workspace save/restore is keyed on file paths, so adding a column is safe. Cleaning up my temporary files:

Bitti. Tüm araçların dosya tablolarına (tablosu olan araçlar: Birleştir, Dönüşümlü Karıştır, Döndür, Çıkar) **Folder** sütunu eklendi:

- `FileColumn.java` (pdfsam-ui-components): yeni `FOLDER` girdisi — dosyanın bulunduğu klasörü tam yol ile gösterir, ipucu (tooltip) ve erişilebilirlik metni içerir, harf sırasına göre sıralanabilir.
- Dört aracın seçim paneline `FileColumn.FOLDER` eklendi (Name'den hemen sonra): `MergeSelectionPane`, `AlternateMixSelectionPane`, `RotateSelectionPane`, `ExtractSelectionPane`.
- `FileColumnTest.java`: yeni sütun için gözlem değeri, metin değeri ve karşılaştırıcı testleri eklendi.

Tek dosya alan araçlar (Böl, Yer imlerine göre böl, Boyuta göre böl, Arka sayfalar) tablo yerine tek dosya alanı kullandığından kapsam dışı.

Not: Projeyi derlemek için JDK 25 gerekiyor (araç zinciri + `--release 25`), ancak bu makinede yalnızca JDK 17 var; ayrıca Maven derleme eklentileri de yerel depoda eksik. Bu yüzden derleme/test çalıştırılamadı — değişiklikler mevcut `NAME` sütununun desenini birebir izliyor.