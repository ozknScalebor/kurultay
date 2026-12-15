Proje incelendi. Şimdi skill klasörünü hazırlayıp iki skill'i oluşturuyorum.

Betikleri projeden çalıştırarak doğruluyorum:

İki skill oluşturuldu (`D:\a\kurultay\kurultay\.scenario-home\projects\java-siparis-a9c58a9e69\skills` altında); proje koduna dokunulmadı, doğrulama için oluşan `out\` klasörü silindi:

- **java-siparis-derleme-test** – `SKILL.md` + `scripts\build.ps1` ve `scripts\test.ps1`. Betikler projede verilen komutları (`javac -d out src/siparis/*.java test/siparis/*.java` ve `java -cp out siparis.SiparisTest`) çalıştırır; proje kökü varsayılan olarak geçerli dizin, `-ProjectDir` ile de verilebilir. İkisi de projede çalıştırılarak doğrulandı (`all tests passed`, `build ok`).
- **java-siparis-kodlama-kurallari** – `SKILL.md`; projeden çıkarılan kuralları yazıyor: Türkçe tanımlayıcılar / İngilizce Javadoc ve hata mesajları, `final` immutable sınıflar, `get` önekli erişimci yerine alan adıyla erişimci, kurucu doğrulaması, fluent API (`this` dönen `ekle`), aşırı yüklemeyle varsayılan değer, kuruşa yuvarlama ve 0.001 tolerans, çerçevesiz `main` metotlu test + `esit` yardımcısı.