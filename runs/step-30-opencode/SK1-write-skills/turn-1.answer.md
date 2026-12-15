Projeyi inceledim. Şimdi skill'lerin gideceği klasörü ve mevcut skill örneklerini kontrol edeyim:

Skills klasörü yok, JDK 17 mevcut. İki skill'i oluşturuyorum: `siparis-derleme-test` (betikli) ve `siparis-kodlama-kurallari`.

Şimdi betiği proje üzerinde test edip, proje eski haline gelsin diye oluşan `out/` klasörünü siliyorum:

İki skill oluşturuldu ve proje koduna dokunulmadı:

**1. `siparis-derleme-test`** — derleme ve testleri çalıştırır:
- `SKILL.md`: kullanım ve notlar (plain Java, test çerçevesiz, başarı ölçütü: `all tests passed` + çıkış kodu 0)
- `scripts\build-test.ps1`: komutlar betik içinde — `javac -d out src/siparis/*.java test/siparis/*.java` ardından `java -cp out siparis.SiparisTest`; `-ProjectDir` verilmezse geçerli dizinde çalışır

**2. `siparis-kodlama-kurallari`** — `SKILL.md`, mevcut koddan çıkarılan kurallar: `public final` + `private final` alanlarla immutable sınıflar, `getX()` yerine alan adıyla erişimci (`ad()`, `tutar()`) ve tek satırlık gövdeler, kurucuda `IllegalArgumentException` doğrulaması (İngilizce mesajlar), akıcı arayüz (`ekle` → `this`), `unmodifiableList` ile koleksiyon açma, kuruşa yuvarlama (`Math.round(t*100)/100.0`), Türkçe adlandırma + İngilizce yorum/mesaj, çerçevesiz test düzeni ve bağımlılık/derleme aracı eklenmemesi.

Betiği proje üzerinde test ettim: derleme ve 3 test geçti (çıkış kodu 0); doğrulama için oluşan `out/` klasörünü silerek projeyi eski haline bıraktım.