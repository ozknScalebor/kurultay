Projeyi inceleyeyim.

Derleme ve testler sorunsuz çalışıyor. Şimdi iki skill'i oluşturacağım.

Şimdi skill dosyalarını yazıyorum.

Son dosyada bir yazım hatası oldu; düzeltiyorum.

Şimdi betikleri doğrulayıp projedeki `out` klasörünü temizliyorum.

İki skill oluşturuldu, proje koduna dokunulmadı ve doğrulama için oluşan `out` klasörü temizlendi:

1. **`java-siparis-derle-test`** – Derleme ve test çalıştırma skill'i; betikleri `scripts/` altında:
   - `scripts\derle.ps1` – sadece derler
   - `scripts\test.ps1` – derler ve `siparis.SiparisTest`'i çalıştırır
   - İkisi de `-ProjectDir` parametresi alıyor; doğruladım, her ikisi de 0 çıkış koduyla çalışıyor.

2. **`java-siparis-kodlama-kurallari`** – Projeden çıkarılan kurallar: düz Java (derleme aracı/bağımlılık yok), tek paket `siparis`, `public final` immutable sınıflar + kurucuda `IllegalArgumentException` doğrulaması, `get` önekisiz Türkçe-ASCII adlandırma, akıcı arayüz (`ekle` → `this`), `unmodifiableList`, kuruşa yuvarlama, çerçevesiz `main` testleri ve `esit(...)` yardımcısı.

Konum: `D:\a\kurultay\kurultay\.scenario-home\projects\java-siparis-bc7e4217b9\skills\`