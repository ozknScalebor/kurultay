Projeyi inceledim. Şimdi derleme/test komutlarının çalıştığını doğrulayıp skill klasörünü hazırlayayım.

Derleme ve testler sorunsuz çalışıyor. Şimdi skill klasörlerini oluşturuyorum.

`out/` klasörü `.gitignore`'da zaten var; doğrulama için derlediğim çıktıyı sonda temizleyeceğim. Şimdi iki skill'i yazıyorum.

Şimdi betiği test edip projeyi eski haline getiriyorum (`out/` klasörünü siliyorum).

Tamamlandı. İki skill, projenin skill klasörüne yazıldı (proje koduna dokunulmadı, `out/` temizlendi):

**1. `siparis-derle-test`** — derleme ve test
- `SKILL.md`: derleme aracı olmadığını, betik kullanımını, beklenen çıktıyı (`all tests passed`, çıkış kodu 1) anlatıyor.
- `scripts/derle-test.ps1`: `out/` temizler, `javac -d out src/siparis/*.java test/siparis/*.java` ile derler, `java -cp out siparis.SiparisTest` ile testleri çalıştırır. İsteğe bağlı `-ProjectDir` parametresi var. Betiği çalıştırıp doğruladım: tüm testler geçti.

**2. `siparis-kodlama-kurallari`** — mevcut koddan çıkardığım kurallar:
- Düz Java, dış bağımlılık yok, paket `siparis`, Türkçe adlar ASCII yazılır (`Urun`, `indirimYuzde`).
- `public final` sınıflar, `private final` alanlar, setter yok; `ekle(...)` zincirleme `this` döner; listeler `Collections.unmodifiableList` ile dışa verilir.
- Erişiciler `getX` değil alan adıyla: `adet()`, `tutar()`, `toplam()`.
- Kurucuda doğrulama, `IllegalArgumentException` + İngilizce mesaj, tek satır `if (x) throw ...`.
- Yalnızca genel API'ye kısa İngilizce Javadoc; satır içi yorum yok.
- Testler çerçevesiz `main` ile; `esit(beklenen, gercek, ne)`, 0.001 tolerans, `ok`/`FAIL` çıktısı.