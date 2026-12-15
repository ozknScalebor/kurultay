Projeyi inceleyip iki skill (derleme/test + kodlama kuralları) oluşturacağım. Önce proje dosyalarını ve mevcut skill klasörünü okuyorum.

Proje küçük ve net: düz Java (derleme aracı yok), `siparis` paketi, framework'süz main-tabanlı test. Kurultay'ın proje skill klasörü boş görünüyor; iki skill'i oraya yazıyorum.

Üç dosya yazıldı. Şimdi .bat dosyasını cmd güvenliği için CRLF/ASCII'e normalize edip betiği proje kökünde bir kez çalıştırarak doğrulayacağım.

Betik çalışıyor: derleme tamam, `all tests passed`, çıkış kodu 0. Doğrulama sırasında oluşan `out\` klasörünü projeyi olduğu gibi bırakmak için siliyorum.

İki skill oluşturuldu ve derleme/test betiği doğrulandı. Proje kodu değiştirilmedi.

**Oluşturulan skill'ler** (Kurultay proje skill klasöründe):

1. **`build-test`** — `D:\a\kurultay\kurultay\.scenario-home\projects\java-siparis-6856a3dea9\skills\build-test\`
   - `scripts\build-and-test.bat`: projeyi `javac -d out ...` ile derleyip `java -cp out siparis.SiparisTest` ile test eder. Argümansız → derle + test; `build` → yalnızca derle. Çıkış kodu 0 = başarı.
   - `SKILL.md`: betiğin proje kökünden çağrılması, çıktı yorumlama (`all tests passed` / `FAIL ...`), Maven/Gradle yasak, `-encoding` eklenmemesi, `javac` yoksa kullanıcıya bildirilmesi notlarıyla.

2. **`coding-conventions`** — `...\skills\coding-conventions\SKILL.md`
   - Mevcut koddan çıkarılan kurallar: düz Java SE ve dış bağımlılık yok; tek paket `siparis`; `public final class` + immutable değer sınıfları (setter yok, `Collections.unmodifiableList`); kurucuda `IllegalArgumentException` doğrulaması; Türkçe ama ASCII tanımlayıcılar (`Siparis`, `birimFiyat`) + İngilizce Javadoc/hata mesajları; akıcı `ekle(...)` API'si; kuruşa yuarlama (`Math.round(t*100)/100.0`); framework'süz tek `main()` test düzeni (`esit(...)` yardımcısı, `System.exit(1)`); dosya yerleşimi.

**Doğrulama:** Betik proje kökünde çalıştırıldı — derleme tamam, 3 test `ok`, `all tests passed`, çıkış kodu 0. Bat dosyası CRLF/ASCII'e normalize edildi. Doğrulama sonrası oluşan `out\` klasörü silindi; proje ilk halinde.