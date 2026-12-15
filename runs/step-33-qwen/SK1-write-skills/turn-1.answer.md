Projeyi inceleyip iki skill oluşturacağım. Önce proje dosyalarını okuyorum.

Proje: bağımlılıksız düz Java kütüphanesi; Türkçe alan adları (Siparis, Kalem, Urun), immutable sınıflar, framework'süz main-tabanlı test koşucu. Şimdi mevcut skill klasörünü ve JDK'yı kontrol ediyorum.

JDK 17 mevcut, skills klasörü boş. Şimdi iki skill'i oluşturuyorum: `build-test` (betikleri `scripts/` altında) ve `coding-conventions`.

Skill dosyaları oluşturuldu. Şimdi betikleri proje klasöründen çalıştırarak doğruluyorum.

Betikler çalışıyor: derleme başarılı, `all tests passed`. Doğrulama sırasında oluşan `out/` klasörünü temizleyip projeyi eski haline bırakıyorum.

Tamamlandı. Proje koduna dokunmadım; iki skill Kurultay'ın proje skill klasöründe oluşturuldu.

## Oluşturulan skill'ler

**1. `build-test`** — `D:\a\kurultay\kurultay\.scenario-home\projects\java-siparis-0ae7ac3a4e\skills\build-test\`
- `scripts\build.bat` → `javac -d out src/siparis/*.java test/siparis/*.java`
- `scripts\test.bat` → derleme + `java -cp out siparis.SiparisTest`
- Komutlar `kurultay.config.json` ve README'deki tanımlı komutlarla birebir aynı; betikler proje klasöründen çalıştırılabiliyor ya da ilk argüman olarak proje klasörü alabiliyor. SKILL.md, başarı (`all tests passed`, exit 0) ve başarısızlık (`FAIL ...` satırları, exit 1) çıktısının nasıl okunacağını da açıklıyor.

**2. `coding-conventions`** — `...\skills\coding-conventions\SKILL.md`
Mevcut koddan çıkardığım kurallar:
- Türkçe alan adları ASCII yazımla (`Siparis`, `Kalem`, `ekle`, `indirimYuzde`…); Javadoc ve hata mesajları İngilizce
- Immutable sınıflar: `public final class`, `private final` alan, setter yok
- `get` öneki olmayan tek satır erişimciler (`public int adet() { return adet; }`)
- Kurucu argüman doğrulaması + `IllegalArgumentException`
- Fluent API (`ekle` `this` döner), `Collections.unmodifiableList`
- Para: `double` lira, toplamda kuruşa yuvarlama (`Math.round(t * 100) / 100.0`)
- Framework'süz testler: `main` tabanlı `SiparisTest`, `esit(beklenen, gercek, ne)` yardımcısı, 0.001 tolerans, `ok`/`FAIL` çıktısı ve exit kodu kuralları
- Build tool/test framework getirme yasağı, testlerin mevcut koşucuya eklenmesi

## Doğrulama
JDK 17 ile her iki betik proje klasöründen çalıştırıldı: derleme başarılı, `ok two pens / pens and a notebook / an empty order` → `all tests passed` (exit 0). Doğrulama sonrası oluşan `out/` klasörünü sildim; proje bırakıldığı gibi kaldı.