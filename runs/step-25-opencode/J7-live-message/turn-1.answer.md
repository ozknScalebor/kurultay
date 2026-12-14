Şimdi Maven ile derleyerek doğrulayayım (internet erişimi olmadan, offline modda):

JDK 25 mevcut. Maven'in `--toolchains` seçeneğiyle proje dışı ayar değiştirmeden derleyeyim:

I18n modülü gettext kaynak üretimi için internet istiyor (offline ortamda üretilemediği için antrun adımı başarısız). Bu benim değişimimle ilgisiz. `-am` olmadan, yerel depodaki önbelleğe alınmış bağımlılıklarla sadece extract modülünü derlemeyi deneyeyim:

Sorun netleşti: makinede GNU gettext araçları (`msgcat`) yok; o yüzden i18n modülünün kaynak üretimi çalışmıyor — benim değişimimle ilgisiz bir ortam eksikliği. Derleme doğrulamasını yine de yapabilmek için geçici bir çözüm deneyeyim (target/ altında, projeye dokunmadan):

Derleme başarılı. Geçici yardımcı dosyaları temizleyeyim ve değişimle ilgili başka referans var mı kontrol edeyim:

Tamamlandı. Extract aracının dosya tablosundan Size sütununu kaldırdım:

- `pdfsam-tools\pdfsam-extract\src\main\java\org\pdfsam\tools\extract\ExtractSelectionPane.java:46` – tabloya iletilen sütunlardan `LongColumn.SIZE` çıkarıldı; tabloda artık Yükleme, Ad, Sayfalar ve Son Değiştirme sütunları var. (`LongColumn` içeri aktarımı `LAST_MODIFIED` için hâlâ gerekli olduğu üzere bırakıldı.)

Doğrulama ve notlar:
- Değişen dosyayı JDK 25 ile `javac` kullanarak derledim; derleme hatasız geçti.
- Maven ile tam derleme yapamadım: makinede GNU gettext araçları (`msgcat`) kurulu olmadığı için `pdfsam-i18n` modülünün kaynak üretimi başarısız oluyor ve bu da reaktördeki tüm derlemeyi engelliyor. Bu, benim değişimimle ilgisiz bir ortam eksikliği; isterseniz `msgcat` kurulumunu siz yapabilirsiniz.