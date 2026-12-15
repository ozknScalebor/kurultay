Projeyi inceleyip iki skill oluşturacağım. Önce proje dosyalarını okuyorum.

Projeyi inceledim: düz Java (derleme aracı yok), `src/siparis/` kaynaklar, `test/siparis/` framework'süz testler, `out/` derleme çıktısı. Şimdi `.gitignore`'a bakıp iki skill'i Kurultay'ın skills klasörüne yazacağım.

`.gitignore` yalnızca `out/`'u yok sayıyor. Şimdi iki skill'i yazıyorum: `siparis-derle-test` (betikleri scripts/ içinde) ve `siparis-kodlama-kurallari`.

SKILL.md'de bir yazım hatası gördüm (`bekenen` → `bekenen`), düzeltiyorum.

İkinci satırdaki ikinci hatayı da kontrol edip düzelteyim.

Test dosyasındaki gerçek parametre adını kontrol edip SKILL.md'yi ona göre düzeltiyorum.

Parametre adı `bekenen` (l harfli); SKILL.md'nin 45. satırında l eksik. Düzeltiyorum.

Klavye üzerinde l harfini güvenle ayırt edemediğim için düzeltmeyi programatik yapıyorum: l'siz "beke" + "nen" dizisini, "bek" + "len" + "en" ile değiştireceğim (UTF-8 koruyarak).

Yazım hatası düzeldi. Şimdi derleme-test betiğini gerçekten çalıştırarak doğruluyorum.

Betik çalışıyor: derleme + 3 test geçti, çıkış kodu 0. Betiğin ürettiği `out/` klasörünü silip projeyi eski haline bırakıyorum.

İki skill oluşturuldu ve doğrulandı; projenin kodu değiştirilmedi (betiğin ürettiği `out/` klasörü silindi).

## Oluşturulan skill'ler

**1. `siparis-derle-test`** — `D:\a\kurultay\kurultay\.scenario-home\projects\java-siparis-5c6e05b056\skills\siparis-derle-test\`
- `scripts\build.cmd` — `javac -d out src\siparis\*.java test\siparis\*.java`
- `scripts\test.cmd` — önce derler, sonra `java -cp out siparis.SiparisTest`; derleme başarısızsa test koşmaz, çıkış kodu hatalıysa sıfırdan farklı olur
- Her iki betik ilk argüman olarak proje klasörü alabilir; SKILL.md, test çıktı biçimini (`ok   <ad>` / `FAIL <ad>: expected <bekenen>, got <gercek>` / `all tests passed`) açıklıyor

**2. `siparis-kodlama-kurallari`** — `...\skills\siparis-kodlama-kurallari\SKILL.md`
Koddan çıkardığım kurallar:
- Düz Java, derleme aracı ve bağımlılık yok; testler framework'süz `main` metodu
- `public final` sınıflar, `private final` alanlar (değişmez değer nesneleri), setter yok
- Akıcı arayüz: `ekle(...)` `this` döndürür; varsayılan değer overload ile verilir
- Türkçe ASCII isimlendirme (`Siparis`, `Urun`, `adet`), `get`/`set` öneki yok; Javadoc ve hata mesajları İngilizce
- Kurucuda `IllegalArgumentException` doğrulaması; koleksiyonlar `unmodifiableList` ile dışa açılır
- Para `double` + kuruşa yuarlama (`Math.round(t * 100) / 100.0`), `String.format` ile hizalama
- Test deseni: `esit(bekenen, gercek, ad)` 0.001 tolerans, `failed` sayacı, `System.exit(1)`

## Doğrulama
`test.cmd` betiğini proje klasörü argümanıyla çalıştırdım: derleme başarılı, 3 test geçti (`all tests passed`, çıkış kodu 0).