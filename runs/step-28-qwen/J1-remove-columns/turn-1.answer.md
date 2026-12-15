Merge aracındaki dosya tablosunun ilgili kodunu bulmak için önce arama yapıyorum.

Doğrudan metin bulunamadı; sütunlar muhtemelen Java kodunda programatik olarak tanımlı. Merge aracının dosya tablosunu arıyorum.

Merge aracının seçim panosunu inceleyerek hangi sütunların kullanıldığını görmek istiyorum.

Sütunlar `MergeSelectionPane`'de tanımlı. Şimdi `MultipleSelectionPane` yapıcısını ve ilgili testi kontrol ediyorum.

Test sütunlara doğrudan referans vermiyor. `MultipleSelectionPane` yapıcısının imzasını doğrulayıp değişikliği yapıyorum.

Yapıcı varargs aldığı için sütunları kaldırmak güvenli. Değişikliği yapıyorum:

Son durumunu doğrulayıp merge modülünde `LongColumn` kullanımının kalmadığını kontrol ediyorum.

Değişiklik tamam. Şimdi derleyerek doğruluyorum (çevrimdışı modda, internete gitmemesi için):

Çevrimdışı derleme, yerel Maven deposunda `com.soberlemur:soberlemur-parent:1.0.26` ebeveyn POM'u bulunmadığı için çalışmadı; indirmek ise bu bilgisayar kurallarına aykırı, o yüzden derlemeyi atlıyorum. Statik doğrulama yapıyorum — merge panelinde sütunlara başka bir bağımlılık var mı diye bakıyorum:

Başka bağımlılık yok. Son bir kontrol olarak `SelectionTable`'ın sütunları nasıl kullandığına bakıyorum:

Tamamlandı. Merge aracının dosya tablosundan **Size** ve **Last modified** sütunlarını kaldırdım:

**Değişiklik** — `pdfsam-tools\pdfsam-merge\src\main\java\org\pdfsam\tools\merge\MergeSelectionPane.java`
- Yapıcıya iletilen sütun listesinden `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` çıkarıldı; artık tabloda sıra numarası, ad, sayfa sayısı, sayfa aralığı ve seçili sayfalar sütunları var (loading sütunuyla birlikte).
- Artık kullanılmayan `LongColumn` import'u da silindi.

**Doğrulama**
- `MultipleSelectionPane` ve `SelectionTable` sütunları varargs olarak aldığı için ve yalnızca `PageRangesColumn`/`PaceColumn` varlığını kontrol ettiği için (ikisi de hâlâ iletiliyor) başka bir kod etkilenmiyor.
- Merge modülünde `LongColumn` referansı kalmadı; `MergeSelectionPaneTest` kaldırılan sütunlara referans vermiyor.
- Derleme doğrulaması yapılamadı: Maven, yerel depoda olmayan `com.soberlemur:soberlemur-parent:1.0.26` ebeveyn POM'unu indirilmeye çalışıyor; bu bilgisayarda internetten indirme yapılmadığı için `mvn -o` derlemesi başarısız oldu. Değişikliği bilgisayarınızda `mvn -pl pdfsam-tools/pdfsam-merge -am compile` ile doğrulayabilirsiniz.