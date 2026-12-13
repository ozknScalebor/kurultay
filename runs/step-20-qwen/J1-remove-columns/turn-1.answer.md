I'll find the file table in the Merge tool and remove those columns.

Found it — `MergeSelectionPane.java` passes `LongColumn.SIZE` and `LongColumn.LAST_MODIFIED` to the table. Let me read the file.

Now I'll remove both columns and the now-unused `LongColumn` import:

Let me check the merge test for column assertions:

No tests assert on those columns. Now verifying the module compiles:

The project requires a JDK 25 toolchain that isn't configured. Let me check what JDKs are available:

JDK 25 exists on the machine, but no toolchains definition. Let me look at how the pom configures toolchains and check `~/.m2/toolchains.xml`:

The pom requires a JDK 25 toolchain; `~/.m2/toolchains.xml` only defines JDK 17. Let me confirm the pom requirement, then add a JDK 25 entry alongside the existing one:

The toolchain profile only activates when Maven runs on a JDK older than 25. So instead of editing the user's `toolchains.xml`, I'll run Maven itself with JDK 25 as `JAVA_HOME` (per-process only, no config change):

That failure is in `pdfsam-i18n` (a translation-resource rename step), unrelated to my change. Let me check how that module works:

`he.po` exists. The gettext plugin generates `Messages_iw.properties` from it — let me see why it wasn't generated:

The gettext plugin produced empty bundles on this Windows machine (no gettext tools), so the Hebrew properties file was never generated and the antrun rename fails. That's an environment issue, unrelated to my change. I'll skip the antrun step for this compile check:

`pdfsam-i18n` passed now; next failure is `pdfsam-themes`: `module not found: javafx.base` — the JavaFX platform classifier likely isn't being selected. Let me check how the pom picks the JavaFX platform:

`CI=true` is set (GitHub Actions runner), which activates the `ci-javafx-provided` profile expecting JavaFX to be supplied externally. Let me check how the CI workflow builds:

CI uses a Liberica JDK with bundled JavaFX (`jdk+fx`), which is why JavaFX is `provided`. Let me see how the pom resolves the platform classifier normally:

CI compiles with JavaFX bundled in the JDK; this machine's Temurin has none. The simplest local fix is to deactivate the CI profile so Maven pulls the Windows-classified JavaFX jars. Let me confirm the openjfx POM resolves platform artifacts, then rerun:

The openjfx POM resolves the platform classifier via its own OS profiles. Rerunning with the CI profile disabled and the antrun rename skipped:

Compilation passed. Before finishing, let me check nothing else in the merge flow depends on those columns, and run the merge module's tests to be safe:

Only other tools (extract, alternate-mix, rotate) still use those columns — untouched as intended. Now running the merge module's tests:

Tamamlandı. Merge aracının dosya tablosundan **Size** ve **Last modified** sütunlarını kaldırdım.

## Değişiklik

`pdfsam-tools\pdfsam-merge\src\main\java\org\pdfsam\tools\merge\MergeSelectionPane.java`:

- Tablo sütun listesinden `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` çıkarıldı. Kalan sütunlar: Loading, Name, Pages, PageRanges, SelectedPages.
- Kullanılmayan `LongColumn` import'u silindi.

Başka hiçbir yer merge tablosunun bu sütunlarına bağımlı değil (extract, alternate-mix ve rotate araçları kendi sütun listelerinde bunları hâlâ kullanıyor; onlara dokunmadım).

## Doğrulama

- `pdfsam-tools/pdfsam-merge` ve tüm bağımlı modüller JDK 25 ile derlendi — başarılı.
- `pdfsam-merge` modülünün tüm testleri geçti (exit code 0). Testler kaldırılan sütunlara atıfta bulunmuyordu.

Not: Bu makinede derlemeyi çalıştırırken iki yerel ortam engeli vardı (deponun kendisiyle ilgisi yok): `CI=true` ortam değişkeni JavaFX'i JDK içinde bekleyen `ci-javafx-provided` profilini etkinleştiriyordu (bu makinedeki Temurin'de JavaFX yok), bu yüzden `-P "!ci-javafx-provided"` ile derledim; ayrıca gettext aracı bulunmadığından `pdfsam-i18n`'deki İbranice dosya adı değiştirme adımı `-Dmaven.antrun.skip=true` ile atlandı. Depoya bu bayraklarla ilgili hiçbir değişiklik yapmadım.