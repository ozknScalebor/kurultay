Proje yapısını inceledim. Şimdi yetenekleri (skills) oluşturacağım.

Skills klasörü yok; oluşturuyorum ve skill dosyalarını yazıyorum.

Şimdi betikleri projede çalıştırarak doğruluyorum.

İki betik de çalışıyor. Doğrulama sırasında projede oluşan `out/` klasörünü temizliyorum.

İki skill de `D:\a\kurultay\kurultay\.scenario-home\projects\java-siparis-a2d76991b4\skills` altına oluşturuldu; proje koduna dokunulmadı:

- **siparis-derle-ve-test** — `scripts/build.ps1` (derleme) ve `scripts/test.ps1` (derle + `siparis.SiparisTest`'i çalıştır) içerir. Betikler `-ProjectDir` alır (varsayılan geçerli klasör), javac/java çıkış kodunu aynen döner. İkisi de projede çalıştırılarak doğrulandı (`all tests passed`, çıkış 0).
- **siparis-kodlama-kurallari** — koddan çıkan kuralları yazar: ASCII Türkçe tanımlayıcılar (`Siparis`, `birimFiyat`), İngilizce Javadoc/hata mesajları, `get` öneksiz erişimciler, immutable `public final` sınıflar, kurucu doğrulama, akıcı API (`ekle(...)` -> `this`), tek satırlık kısa metotlar, çerçevesiz test kalıbı (`esit(...)`, `FAIL`/`all tests passed`).

Doğrulama için projede oluşan geçici `out/` klasörü silindi; proje eski halinde.