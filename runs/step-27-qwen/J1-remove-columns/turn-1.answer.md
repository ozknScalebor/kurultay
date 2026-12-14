Merge aracındaki dosya tablosunun kaynak kodunu bulup Size ve Last modified sütunlarını kaldıracağım. Önce ilgili dosyaları arayayım.

Merge aracının dosya tablosu `MergeSelectionPane.java` içinde. Şimdi dosyayı ve ilgili sütun tanımlarını okuyayım.

Dosya tablosunun sütunları `MergeSelectionPane` kurucusunda tanımlı. Test dosyasında da sütunla ilgili bir kontrol olup olmadığına bakayım.

Test dosyası sütunlara dokunmuyor; yalnızca `MergeSelectionPane` üzerinde değişiklik yeterli. Size ve Last modified sütunlarını kaldırıyorum.

Kullanılmayan `LongColumn` içe aktarmasını da kaldırıyorum.

Son dosya durumunu kontrol edip derlemeyi doğrulayayım.

Değişiklik tamam. Şimdi çevrimdışı derleme ile doğrulamayı deneyeyim (internetten bir şey indirmemek için offline modda).

Offline derleme, yerel Maven deposunda üst POM (`com.soberlemur:soberlemur-parent:1.0.26`) bulunmadığı için çalışmadı; internetten indirme yapamayacağım için Maven doğrulamasını tamamlayamıyorum. Onun yerine merge modülünde artık `LongColumn` referansı kalmadığını kontrol edeyim.

Değişiklik tamamlandı. Merge aracının dosya tablosundan **Size** ve **Last modified (Modified)** sütunları kaldırıldı.

**Yapılan değişiklik** — `pdfsam-tools\pdfsam-merge\src\main\java\org\pdfsam\tools\merge\MergeSelectionPane.java`:
- Tablo sütunlarından `LongColumn.SIZE` ve `LongColumn.LAST_MODIFIED` çıkarıldı; tabloda artık yalnızca Loading, Name, Pages, Page ranges ve Selected pages sütunları var.
- Artık kullanılmayan `LongColumn` içe aktarması silindi.

**Doğrulama:**
- Merge modülünde `LongColumn` referansı kalmadığı kontrol edildi (kalan iki eşleşme ilgisiz: bir testteki `.size()` çağrısı ve bir ipucu metni).
- `MergeSelectionPaneTest` bu sütunlara dair bir doğrulama içermiyor; test değişikliği gerekmedi.
- `LongColumn` enum'ına dokunulmadı; extract, rotate ve alternate-mix araçları hâlâ bu sütunları kullanıyor.
- Maven derlemesi offline modda denendi ancak üst POM (`com.soberlemur:soberlemur-parent:1.0.26`) yerel depoda bulunmadığı için çalıştırılamadı; bilgisayara indirme yapılmadığından derleme doğrulaması tamamlanamadı.