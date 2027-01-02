Projeyi inceleyip iki skill oluşturacağım. Önce proje dosyalarını okuyayım.

Proje yapısını anladım: düz Java (build aracı yok), `siparis` paketi, çerçevesiz testler. Şimdi skill dosyalarını yazmadan önce mevcut skill klasörünü ve `.gitignore`'u kontrol edeyim.

`.gitignore` zaten `out/`'u kapsıyor, skill klasörü boş. Şimdi iki skill'i oluşturuyorum: `derle-test` (betikli) ve `kodlama-kurallari`.

Şimdi kodlama kuralları skill'ini yazıyorum.

Betiği çalıştırılabilir yapıp proje kökünde bir kez çalıştırarak doğrulayayım.

Betik çalışıyor, tüm testler geçti. Doğrulama sırasında oluşan `out/` klasörünü temizleyip projeyi bulduğum hale getiriyorum.

Tamamlandı. Projeyi inceledim ve iki skill oluşturdum; proje koduna dokunmadım.

## Proje özeti

Düz Java kütüphanesi (build aracı yok): `siparis` paketinde `Urun`, `Kalem`, `Siparis` sınıfları; testler çerçevesiz `main` metoduyla `test/siparis/SiparisTest.java` içinde. Sınıflar `public final` + `private final` alanlarla immutable; Türkçe ASCII isimlendirme (ad, adet, tutar), İngilizce Javadoc ve istisna mesajları.

## Oluşturulan skill'ler

`/home/runner/work/kurultay/kurultay/.scenario-home/projects/java-siparis-40c127c787/skills/` altında:

**1. `derle-test`** — derleme ve test çalıştırma
- `SKILL.md`: kullanım, beklenen çıktı ve notlar
- `scripts/derle-ve-test.sh` (çalıştırılabilir): `javac -d out src/siparis/*.java test/siparis/*.java` + `java -cp out siparis.SiparisTest`; `set -euo pipefail` ile hata durumunda doğru çıkış kodu

**2. `kodlama-kurallari`** — koddan çıkardığım kurallar
- Düz Java, bağımlılık/framework yok; `public final` immutable sınıflar, kurucuda `IllegalArgumentException` doğrulaması
- `get` öneksiz erişimciler, akıcı `ekle(...)` API'si, `unmodifiableList` ile koleksiyon açma
- Türkçe ASCII adlandırma + İngilizce Javadoc/mesajlar; para `double` ve kuruşa yuvarlama
- Çerçevesiz test yapısı (`esit`, 0.001 tolerans, `System.exit(1)`) ve biçim kuralları (4 boşluk, K&R, `%n`)

## Doğrulama

Betiği proje kökünde çalıştırdım: `ok two pens`, `ok pens and a notebook`, `ok an empty order`, `all tests passed` — çıkış kodu 0. Doğrulama sırasında oluşan `out/` klasörünü sildim; proje bulduğum halinde.