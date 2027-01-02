Projeyi inceleyerek başlayayım, sonra iki skill oluşturacağım.

Proje küçük ve net: `siparis` paketinde üç sınıf (`Urun`, `Kalem`, `Siparis`), çerçevesiz bir test sınıfı, build aracı yok — sadece `javac` + `java`. Şimdi hedef skills klasörünü ve `.gitignore`'u kontrol edeyim.

Hedef klasör boş, `out/` build çıktısı için `.gitignore`'da. Şimdi iki skill'i oluşturuyorum:

Küçük bir ayrıntıyı doğrulayayım — test dosyasındaki parametre adının yazımını (SKILL.md'de doğru aktardığımdan emin olmak için) kontrol edip betiği test edeyim:

İlk aramam ("beken") eşleşme bulamadı — kaynak dosyada `bekenen` değil `beklenen` yazıyor. Kendi yazdığım SKILL.md'de bu satırı kontrol edip gerekiyorsa düzelteyim:

Evet, SKILL.md'de yazım hatası var — kaynak koddaki `beklenen` ile düzeltiyorum:

Yanlışlıkla aynı dizgiyi verdim; doğrusunu yazıyorum (dosyadaki `bekenen` → kaynak koddaki `beklenen`):

`test` kipi çalışıyor. `build` kipini ve hatalı kullanım dalını da doğrulayıp `out/` klasörünü temizleyeyim:

Tamamdır. İki skill'i Kurultay'ın proje klasöründe oluşturdum; proje koduna dokunmadım.

## İnceleme özeti

Proje, build aracı olmayan sade bir Java kütüphanesi (`siparis` paketi): `Urun`, `Kalem`, `Siparis` olmak üzere üç değişmez (immutable) sınıf ve JUnit yerine `main` metoduyla çalışan tek bir test sınıfı (`SiparisTest`). Derleme/test komutları `kurultay.config.json` ile README'de birebir aynı.

## Oluşturulan skill'ler

`D:\a\kurultay\kurultay\.scenario-home\projects\java-siparis-af7bb58456\skills\` altında:

**1. `derleme-ve-test/`**
- `SKILL.md` — JDK dışında hiçbir şey kurmamayı, betiği proje kökünde çalıştırmayı ve çıktıyı (`ok` / `FAIL`, çıkış kodları) nasıl okuyacağımızı anlatıyor.
- `scripts/derleme-test.sh` — komutlar bu betikte; `build` ve `test` kipleri `kurultay.config.json`'daki komutların aynısı:
  - `build` → `javac -d out src/siparis/*.java test/siparis/*.java`
  - `test` → derleme + `java -cp out siparis.SiparisTest`

**2. `kodlama-kurallari/`**
- `SKILL.md` — mevcut koddan çıkardığım kurallar: sade Java (bağımlılık/build aracı yok), Türkçe alan terimlerinin ASCII tanımlayıcıları (`Siparis`, `adet`, `indirimYuzde`) ama İngilizce yorum/hata mesajları, `public final class` + kurucuda `IllegalArgumentException` doğrulaması, `get` öneksiz erişimciler, `this` döndüren fluent API, kuruşa yuvarlama (`Math.round(t*100)/100.0`), çerçevesiz `main` tabanlı test sözleşmesi.

## Doğrulama

Betiği proje klasöründe çalıştırarak üç kipini de test ettim: `test` → `all tests passed` (çıkış kodu 0), `build` → hatasız, geçersiz kullanım → kullanım mesajı + çıkış kodu 2. Derleme çıktısı `out/` klasörünü sildim; proje klasörü ilk halinde (yalnızca `README.md`, `kurultay.config.json`, `src`, `test`, `.gitignore`).