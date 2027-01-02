İki yorumu uyguluyorum: önce `Kalem` kurucusuna üst sınır kontrolü, sonra `indirimTutari()` Javadoc'u, ardından `SiparisTest`'e sınır testleri.

`Kalem` tamam. Şimdi test dosyasına istisna yardımcısını ve sınır testlerini ekliyorum.

Değişiklikler tamam. Projede tanımlı komutla derleyip testleri çalıştırıyorum.

Tüm testler geçti. Doğrulama için ürettiğim `out` derleme klasörünü temizliyorum.

İki yorum da uygulandı; derleme ve tüm testler geçti.

**Yapılan değişiklikler:**

- `src/siparis/Kalem.java` (Comment 1): Kurucudaki `adet <= 0` kontrolünün yanına, aynı üslupta `if (adet > 1000) throw new IllegalArgumentException("quantity must be at most 1000");` eklendi. `Siparis.ekle`'nin iki overload'u da `new Kalem(...)` üzerinden geçtiği için tek kontrol bütün giriş noktalarını kapsıyor; 1000'e kadar geçerli, 1001 ve üstü fırlatıyor.
- `src/siparis/Kalem.java` (Comment 2): `indirimTutari()` üzerine `tutar()` ile aynı kalıpta tek satır Javadoc eklendi: `/** The discount amount of the line, in lira. */`
- `test/siparis/SiparisTest.java` (Comment 1'in doğrulaması): `esit` ile aynı çıktı biçiminde `hata` yardımcısı (try/catch ile `IllegalArgumentException` bekler) ve iki sınır testi eklendi: tam 1000 adet kabul edilir (12500.00 beklenir), 1001 adet fırlatır.

**Doğrulama:** `javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest` → 5 test de `ok`, `all tests passed`, çıkış kodu 0. Geçici `out` klasörü silindi; commit/push yapılmadı.

Comment 1: done
Comment 2: done