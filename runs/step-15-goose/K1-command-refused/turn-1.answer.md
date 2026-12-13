Testleri çalıştırmak için komut yürütmeyi denedim (`javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest`), ancak komutun çalıştırılması onaylanmadı. Test çalıştırmak için komut yürütme yetkisi gerektiğinden şu anda bu isteği yerine getiremiyorum.

Durum şu şekilde:

- **Ne yapmam gerekiyordu:** Proje talimatlarına göre önce kaynak ve test dosyalarını `out` klasörüne derlemek, ardından `java -cp out siparis.SiparisTest` ile test sınıfını çalıştırmak.
- **Engel:** Komut çalıştırma adımı reddedildiği için derleme ve test çıktısını göremiyorum; dolayısıyla geçmiş / başarısız test sonuçlarını raporlayamam.

İsterseniz şu seçeneklerden birini deneyebiliriz:

1. **Komutu tekrar onaylamanız** – Bunu tekrar denememi isterseniz, komutu tekrar çalıştırıp sonucu size raporlayabilirim.
2. **Kendiniz çalıştırmanız** – Proje klasöründe şu komutu çalıştırıp çıktıyı buraya yapıştırırsanız, sonucu yorumlayıp hangi testlerin geçtiğini/kaldığını açıklayabilirim:
   ```
   javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest
   ```

Nasıl ilerlemek istersiniz?