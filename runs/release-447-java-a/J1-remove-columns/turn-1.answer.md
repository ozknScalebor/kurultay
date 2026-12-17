Merge aracının dosya tablosu `MergeSelectionPane.java` içinde tanımlı. `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` sütunlarını kaldırıyorum:

Şimdi merge aracının test dosyasında bu sütunlara bağlı bir kontrol var mı bakıyorum:

Testlerde etkilenen bir şey yok. Dosyanın son halini doğrulayıp derlemeyi deniyorum:

Maven var. Çevrimdışı derleme deniyorum (internetten bir şey indirmeden):

Derleme doğrulaması yapılamadı: proje POM'unun üst öğesi `com.soberlemur:soberlemur-parent:1.0.26` yerel Maven deposunda yok ve internetten indirme iznim olmadığı için çevrimdışı derleme başarısız oldu.

Yapılan değişiklik:
- `pdfsam-tools/pdfsam-merge/src/main/java/org/pdfsam/tools/merge/MergeSelectionPane.java:49` – tablo sütunlarından `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` kaldırıldı, artan sütunlar: Loading, Name, Pages, PageRanges, SelectedPages
- Kullanılmayan `LongColumn` import'u silindi

Merge aracının testleri bu sütunlara bağlı olmadığı için başka değişiklik gerekmedi; diğer araçların (rotate, extract, alternate-mix) kendi tabloları aynı kaldı.