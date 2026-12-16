Kaldıracam — önceki iş Extract tablosundaydı; "da" ile Rotate'te yapılanın aynısını Extract için istediğinizi anlıyorum. Önce dosyanın güncel durumunu kontrol edeyim (araya Folder sütunu eklenmiş olabilir).

Dosya aracı önbelleğine göre değişmedi, ancak hafıza bu dosyaya Folder sütunu eklendiğini söylüyor. Çelişkiyi tek grep ile netleştireyim.

Güncel durum netleşti: bu çalışma ağacında ExtractSelectionPane'de Folder sütunu yok (başka oturumun kaydı bu ağaca yansımamış); dosya hâlâ Loading, Name, Pages, Last modified içeriyor. `LongColumn.LAST_MODIFIED`'ı kaldırıyorum — Size zaten gittiği için `LongColumn` import'u da artık kullanılmayacak, onu da siliyorum.

Son kontrol: dosyada `LongColumn` referansı kalmadığını doğrulayayım.

Hafızayı güncellemeden önce Rotate panosunun bu ağaçtaki gerçek durumunu da hızlıca kontrol edeyim — Folder sütunu kaydı bu ağaçta yoktu, Rotate kaydı için de aynı teyidi yapmam gerek.

Bu ağaçta Rotate panosu hâlâ hem SIZE hem LAST_MODIFIED içeriyor görünüyor — önceki oturumların değişiklikleri bu çalışma ağacında yok. Tam satırları görmek için okuyayım.

Bu ağaçta Rotate değişiklikleri yok. Şimdi hafızaları gerçek durumla senkronize edeyim — önce Rotate hafıza dosyasını okuyayım.

İki hafıza dosyasını da güncel gerçek durumla güncelliyorum.

Tamamlandı. Extract tablosundan Last modified sütunu da kaldırıldı.

**Değişiklik:** `pdfsam-tools\pdfsam-extract\src\main\java\org\pdfsam\tools\extract\ExtractSelectionPane.java`
- Yapıcıdaki `super(...)` listesinden `LongColumn.LAST_MODIFIED` silindi; tablo artık **Loading, Name, Pages** sütunlarını gösteriyor.
- Size önceki adımda gittiği için `LongColumn` dosyada hiç kullanılmıyor; kullanılmayan import da silindi (grep ile teyit edildi, dosyada `LongColumn` referansı kalmadı).
- Paylaşılan `LongColumn` enum'ına dokunulmadı (merge ve alternatemix hâlâ kullanıyor).

**Dikkat ettiğim bir durum:** Hafızada daha önceki bir oturumun Rotate'ten Last modified'ı kaldırdığı ve tablolara Folder sütunu eklediği kayıtlıydı; ama bu çalışma ağacını canlı olarak kontrol ettim — **RotateSelectionPane hâlâ hem SIZE hem LAST_MODIFIED içeriyor, Folder sütunu da yok.** O oturumların değişiklikleri bu ağaca yansımamış. İsterseniz Rotate'teki Last modified kaldırma işlemini bu ağaçta da yeniden yapabilirim.

**Doğrulama:** Bu ortamda Maven derlemesi çalıştırılamıyor (parent POM eksik, internet yok); kendi makinenizde `mvn -pl pdfsam-tools/pdfsam-extract -am compile` ile derleyebilirsiniz.