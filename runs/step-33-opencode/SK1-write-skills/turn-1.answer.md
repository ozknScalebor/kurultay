Projeyi önce inceliyorum.

Projeyi inceledim: düz Java (derleme aracı yok), `siparis` paketinde `Urun`/`Kalem`/`Siparis` sınıfları ve çerçevesiz `SiparisTest` var. Şimdi iki skill'i Kurultay'ın skills klasörüne yazacağım.

Skills klasörü yok, klasörlerle birlikte oluşturuyorum.

Şimdi kodlama kuralları skill'ini yazıyorum.

Şimdi betiği proje klasöründe çalıştırıp doğruluyorum.

Betiğe ilişkin doğrulama başarılı. Betiğin oluşturduğu `out/` klasörünü silip projeyi eski haline getiriyorum.

İki skill'i `D:\a\kurultay\kurultay\.scenario-home\projects\java-siparis-137ec06a52\skills` altına oluşturdum; proje koduna dokunmadım:

**1. `java-siparis-derle-test`**
- `SKILL.md`: derleme/testin nasıl yapılacağı, betiğin kullanımı, çıkış kodu kontrolü.
- `scripts/derle-test.ps1`: `javac -d out ...` ile derleyip `java -cp out siparis.SiparisTest` ile testleri çalıştırıyor; hata durumunda sıfırdan farklı çıkış kodu veriyor. Proje klasöründen çalıştırarak doğruladım (testler geçti), ardından oluşturduğu `out/` klasörünü sildim.

**2. `java-siparis-kodlama-kurallari`**
- `SKILL.md`: projenin mevcut kodundan çıkardığım kurallar: düz Java (JDK dışı bağımlılık yok), değişmez sınıflar (`public final`, `private final`), kurucuda `IllegalArgumentException` doğrulaması, `get` önekisiz erişimciler, akıcı API (`ekle` → `this`), `Collections.unmodifiableList`, kuruşa yuvarlama, ASCII Türkçe tanımlayıcılar ve .java dosyalarına Türkçe karakter yazmama, çerçevesiz test stili, `String.format` ile hizalı çıktı.