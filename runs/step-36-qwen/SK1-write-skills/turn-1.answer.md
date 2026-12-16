Projeyi inceleyip iki skill'i (derleme/test + kodlama kuralları) Kurultay'ın proje skill klasörüne oluşturacağım. Önce proje dosyalarını okuyorum.

Projeyi inceledim: düz Java (derleme aracı/bağımlılık yok), `siparis` paketinde immutable final sınıflar, çerçevesiz `main` tabanlı testler. Şimdi iki skill'i Kurultay'ın proje skill klasörüne yazıyorum.

Dört dosya oluşturuldu. Şimdi betikleri proje kökünden çalıştırarak doğruluyorum.

`derle.cmd` sessiz ve çıkış kodu 0 — beklendiği gibi. Şimdi `test.cmd`:

Her iki betik de çalışıyor. Doğrulama için oluşan `out\` klasörünü temizliyorum.

Tamamlandı. Proje koduna dokunulmadı; iki skill Kurultay'ın proje skill klasörüne eklendi.

## İnceleme özeti

- **Düz Java**: Maven/Gradle yok, dış bağımlılık yok; `javac -d out src/siparis/*.java test/siparis/*.java` + `java -cp out siparis.SiparisTest` (kurultay.config.json'daki `verify` ile aynı).
- **Kod biçemi**: `public final class` + `private final` alanlar; değişmez `Urun`/`Kalem`, yapıcıda `IllegalArgumentException` doğrulaması; `Siparis` iç listeyi `unmodifiableList` ile açıyor; `ekle()` zincirlenebilir, overload'lar delegasyonla; erişiciler `getX` değil nitelik adıyla (`ad()`, `toplam()`); İngilizce tek satır javadoc; tanımlayıcılar ASCII Türkçe (Türkçe karakter yok); test çerçevesiz `main` tabanlı (`esit` yardımcısı, `all tests passed` / `System.exit(1)`).

## Oluşturulan skill'ler

`D:\a\kurultay\kurultay\.scenario-home\projects\java-siparis-8a9c13462c\skills\` altında:

1. **`siparis-derle-test`** — derleme ve test; komutlar `scripts\` klasöründe betik olarak:
   - `scripts\derle.cmd` → yalnızca derleme
   - `scripts\test.cmd` → derleme + `siparis.SiparisTest` (derleme hatasında teste geçmez, 1 ile çıkar)
2. **`siparis-kodlama-kurallari`** — yukarıdaki biçem kurallarını (yerleşim, adlandırma, immutable sınıf yapısı, para/yuvarlama, biçem, çerçevesiz test, ASCII kodlama) SKILL.md olarak belgeler.

## Doğrulama

Her iki betik proje kökünden çalıştırıldı: `derle.cmd` sessiz, çıkış kodu 0; `test.cmd` çıktısı `ok   two pens` / `ok   pens and a notebook` / `ok   an empty order` / `all tests passed`, çıkış kodu 0. Doğrulama için oluşan `out\` klasörü silindi.