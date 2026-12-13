Extract tablosundan "Last modified" sütununu da kaldırıyorum. Bu sütun dosyadaki son `LongColumn` kullanımı olduğu için import da kaldırılacak:

Modülde kalan referansı kontrol edip testleri çalıştırıyorum:

Testler geçti (5/5, BUILD SUCCESS). Bellek kaydını iki kırpma işlemini kapsayacak şekilde güncelliyorum (eski dosyayı yenisiyle değiştiriyorum):

Artık gereksiz olan eski kayıt dosyasını siliyorum:

Tamamdır — Extract tablosundan **Last modified** sütunu da kaldırıldı.

**Yapılan değişiklik** (`pdfsam-tools/pdfsam-extract/src/main/java/org/pdfsam/tools/extract/ExtractSelectionPane.java`):
- `super(...)` çağrısından `LongColumn.LAST_MODIFIED` çıkarıldı.
- Dosyada `LongColumn` kullanımı kalmadığı için import da silindi.
- Extract tablosunun yeni sütunları: **Loading, Ad (Name), Folder, Sayfalar (Pages)**.
- Grep doğrulaması: extract modülünde `LongColumn`/`LAST_MODIFIED` referansı kalmadı; testler sütun varsayımı içermiyor.

**Doğrulama:** `mvn -pl pdfsam-tools/pdfsam-extract test` → **5 test, 0 hata, BUILD SUCCESS**.

**Notlar:**
- `AlternateMixSelectionPane`'de Last modified sütunu hâlâ duruyor (istek gelirse oradan da kaldırabilirim).
- Çalışma ağacındaki tüm sütun değişiklikleri (merge/rotate/extract kırpma işlemleri + Folder sütunu ekleme) hâlâ işlenmemiş durumda; istersen tek commit ya da araç bazında ayrı commit'ler hâlinde işleyebilirim.