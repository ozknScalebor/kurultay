Test dosyasında sütun sayısıyla ilgili bir doğrulama yok. Değişikliği derleyerek doğrulayayım:

Bu hata, `pdfsam-i18n` modülündeki değişiklikten bağımsız bir yapı sorunuyla ilgili. Bundan sonra devam edeceğim:

Çeviri kaynakları normalde Crowdin üzerinden indiriliyor (çevrimdışı bayrağı bu işi atlıyor). Çevrimiçi deneyeyim:

`pdfsam-i18n` hatası, çeviri özellik dosyalarının (gettext araçları gerektiren) eksik olması nedeniyle zaten mevcut olan bir sorundur ve benim değişikliğimle ilgisi yoktur. Değişikliğim `pdfsam-extract` modülündedir. Şimdi yalnızca extract modülünü, halihazırda kurulu bağımlılıklarla derleyerek doğrulayayım:

Komşu modüller yerel depoya yüklenmemiş durumda. Bir sonraki adımda, `pdfsam-i18n` modülünde ortam ve yapılandırma sorunlarını atlayarak tekrar deneyeyim:

`pdfsam-i18n` aşama şimdi geçildi; İnternete bağlı olarak sonraki hata, eksik JavaFX platform artifaktlarına yönelik:

`CI=true` JavaFX'i `provided` olarak ayarlayan bir profil etkinleştirir, ancak bu ortamda gerekli modüller bulunmamaktadır. Profil devre dışı bırakılarak doğrulanıyor:

Derleme başarılı. Şimdi ilgili modülün testlerini çalıştırayım:

Tamamlandı. `ExtractSelectionPane.java:46-47` dosyasında dosya tablosunun sütunlarından `LongColumn.SIZE` kaldırıldı (import, `LongColumn.LAST_MODIFIED` hâlâ kullanıldığı için duruyor).

Doğrulama: `pdfsam-extract` modülü derlendi ve 5 testin tamamı (aynen `ExtractSelectionPaneTest`) geçti. Not: Derleme sırasında, bu ortamda değişiklikten bağımsız iki sorun çözüldü — `pdfsam-i18n` çeviri dosyalarının eksikliği (`-Dmaven.antrun.skip=true`) ve CI ortamında JavaFX'i `provided` yapan profil (`-P!ci-javafx-provided`).