Projeyi inceleyip iki skill oluşturacağım. Önce proje dosyalarını okuyorum.

Proje küçük ve derli toplu: düz Java (araçsız), `siparis` paketi, Türkçe ASCII isimler (`Urun`, `Siparis`, `Kalem`), değişmez değer sınıfları, çerçevesiz `main` tabanlı testler. Kuralları bu koddan çıkarıp iki skill'i Kurultay'ın proje skill klasörüne yazıyorum.

Bir yazım hatasını düzeltip (`yuvarlama`) betikleri proje kökünden çalıştırarak doğruluyorum.

Derleme betiği sorunsuz çalıştı (çıkış kodu 0). Şimdi test betiğini çalıştırıyorum.

Testler geçti (`all tests passed`, çıkış kodu 0). Derlemenin ürettiği `out\` klasörünü silip projeyi başladığındaki haline bırakıyorum.

İki skill de hazır ve doğrulanmış durumda.

## Oluşturulan skill'ler (Kurultay proje skill klasöründe)

**1. `siparis-derle-test`** — `D:\a\kurultay\kurultay\.scenario-home\projects\java-siparis-8c50f33499\skills\siparis-derle-test\`
- `scripts\derle.cmd` → `javac -d out src/siparis/*.java test/siparis/*.java`
- `scripts\test.cmd` → derler, sonra `java -cp out siparis.SiparisTest` ile testleri koşar (javac hata verirse java'yı atlar, çıkış kodunu doğru taşır)
- `SKILL.md`: betiklerin proje kökünden çalıştırılması, çıktı ve `ok`/`FAIL`/çıkış kodu anlaminin okunması

**2. `siparis-kodlama-kurallari`** — `...\skills\siparis-kodlama-kurallari\SKILL.md`
Koddan çıkardığım kurallar: düz JDK (bağımlılık/araç yok), Türkçe ASCII tanıtıcılar (sınıflar PascalCase, üyeler camelCase), `public final` değişmez değer sınıfları, `get` öneksiz erişimciler, kurucuda `IllegalArgumentException` doğrulaması, `this` döndüren zincirleme API, `unmodifiableList` ile dışa açılım, para için `double` + `Math.round(t * 100) / 100.0`, İngilizce javadoc/istisna iletileri ama Türkçe kullanıcı çıktısı, 4 boşluk girinti ve tek satır biçem, çerçevesiz `main` tabanlı test yazımı (`esit`, tolerans 0.001, `FAIL` sayacı, `System.exit(1)`).

## Doğrulama
- Her iki betik proje kökünden çalıştırıldı: derleme çıkış kodu 0, testler `all tests passed` (çıkış kodu 0, 3 test geçti).
- Betiklerin derleme sırasında ürettiği `out\` klasörü silindi; proje klasörü ilk halinde (yalnızca `.gitignore`, `kurultay.config.json`, `README.md`, `src`, `test`). Proje koduna dokunulmadı.