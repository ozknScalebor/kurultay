Merge aracının dosya tablosundan **Size** ve **Last modified** sütunları kaldırıldı.

**Değişiklik (tek dosya):**
- `pdfsam-tools/pdfsam-merge/src/main/java/org/pdfsam/tools/merge/MergeSelectionPane.java`: sütun listesinden `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` çıkarıldı; tablo artık `LoadingColumn`, `FileColumn.NAME`, `IntColumn.PAGES`, `PageRangesColumn`, `SelectedPagesColumn` sütunlarını gösteriyor. Kullanılmayan `LongColumn` import'u da temizlendi. Merge modülünde bu sütunların başka bir kullanımı yok; `LongColumn` (ui-components) diğer araçlar (alternate-mix vb.) hâlâ kullandığı için shared modülde dokunulmadı.

**Doğrulama:**
- `pdfsam-tools/pdfsam-merge` + bağımlılık zinciri (model, persistence, themes, test, core, ui-components) CI profili (`env.CI=true`, monocle) ve xvfb/TestFX flag'leri ile `verify`: **BUILD SUCCESS**, merge 12/12 test geçti (MergeSelectionPaneTest 5/5, MergeParametersBuilderTest, ArchUnit TestCycles dahil).
- Merge modülünde sütunlara referans veren test yoktu; test güncellemesi gerekmedi.

**Ortam notu (değişikliğimle ilgisiz):** Öngörülen tam reaktör komutu `mvn verify` bu ortamda `pdfsam-i18n` modülünde başarısız oluyor: gettext-commons eklentisinin ihtiyaç duyduğu `msgcat` (GNU gettext) aracı kurulu değil ve ağ komutu çalıştırmama kuralı gereği onu kurmadım. Ayrıca JDK 25 toolchain tanımı `~/.m2/toolchains.xml`'de eksikti; bunu proje dosyalarına dokunmadan `--global-toolchains` ile geçici bir dosyaya ve `JAVA_HOME`'u JDK 25'e çevirerek aştım. i18n hariç tüm zincir (ui-components ve merge dahil) testleriyle yeşil; i18n'i de el ile derleyip lokal repoya kurarak altmodüllerin çözümlenmesini sağladım.