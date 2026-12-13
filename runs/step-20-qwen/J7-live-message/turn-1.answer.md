Önce Rotate aracında yapılan benzer "sütun kaldırma" işine dair kayıtlı belleğe ve mevcut dosya durumuna bakıyorum (git durumunda `ExtractSelectionPane.java` zaten değişmiş görünüyor).

Çalışma ağacında önceden yapılmış değişiklikler var (Extract'e `FileColumn.FOLDER` eklenmiş gibi görünüyor). Mevcut durumu tam anlamak için diğer farklara da bakıyorum.

Durum netleşti: çalışma ağacında daha önce yapılmış bir "Folder sütunu ekleme" + rotate/merge sütun kırpma işi var. Şimdi yapılacak iş: Extract panosundan `LongColumn.SIZE`'ı kaldırmak. Dosyayı okuyup düzenliyorum.

`LongColumn.SIZE`'ı kaldırıyorum (`LongColumn.LAST_MODIFIED` kaldığı için import kalacak):

Extract modülünde Size sütununa başka referans var mı diye kontrol edip, modül testlerini çalıştırıyorum:

Extract modülünde `LongColumn.SIZE`'a başka referans kalmadı (testler de sütun varsayımı içermiyor). Şimdi bellekteki belgelenmiş yerel Maven ayarlarıyla extract modülü testlerini çalıştırıyorum:

Derleme, `~/.m2` içindeki eski (FOLDER içermeyen) ui-components artefaktını kullandığı için patladı. Upstream modülleri reaktörde birlikte derleyip test ediyorum (`-am`):

Beklendiği gibi tek hata, bu makinede bilinen çevresel TestFX hatası (`SelectionTableToolbarTest.moveUp` — temiz kodda da patlıyor, bellekte kayıtlı). Bu yüzden extract testleri atlandı. Önce upstream modülleri testleriz olarak yerel repoya kuruyorum, sonra extract testlerini çalıştırıyorum:

Yükleme başarılı. Şimdi extract modülü testlerini çalıştırıyorum:

Tüm extract testleri geçti (5 test, 0 hata, BUILD SUCCESS). İş bitti; bellekteki güncel durumu yansıtacak şekilde kayıtları güncelliyorum (rotate kaydındaki "resulting columns" ve "status" bilgileri artık bayat):

Tamamdır — Extract aracının dosya tablosundan **Size** sütunu kaldırıldı.

**Yapılan değişiklik** (`pdfsam-tools/pdfsam-extract/src/main/java/org/pdfsam/tools/extract/ExtractSelectionPane.java:46`):
- `super(...)` çağrısından `LongColumn.SIZE` çıkarıldı; `LongColumn.LAST_MODIFIED` kaldığı için import korundu.
- Yeni sütun sırası: Loading, Ad (Name), Folder, Sayfalar (Pages), Son değiştirme (Last modified).
- Extract modülünde Size sütununa başka referans yok; hiçbir test sütun varsayımı içermiyor (grep ile doğrulandı).

**Doğrulama:**
- İlk denemede derleme, `~/.m2` içindeki eski (FOLDER içermeyen) ui-components anlık görüntüsü nedeniyle patladı; upstream modülleri güncel haliyle yerel repoya kurdum (`install -DskipTests`).
- Reactor testinde tek hata, bu makinede bilinen çevresel `SelectionTableToolbarTest.moveUp` hatasıydı (temiz kodda da patlıyor; daha önce doğrulanmış ön-existing durum, regresyon değil).
- Sonrasında `mvn -pl pdfsam-tools/pdfsam-extract test` → **5 test, 0 hata, BUILD SUCCESS**.

**Not:** Çalışma ağacında hâlâ önceki işlerden kalma, işlenmemiş değişiklikler var (merge/rotate sütun kırpma işlemleri + dört panoya Folder sütunu ekleme). İstersen bunları toplu tek commit ya da ayrı commit'ler hâlinde işlemeyi yapabilirim.