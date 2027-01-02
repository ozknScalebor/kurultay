Siparis sınıfını ve ilgili dosyaları inceleyeyim.

Yeni metodu mevcut stil ile ekliyorum.

Teste de yeni metodun kontrollerini ekleyip çalıştırayım.

Testler geçti. Derleme çıktısı olan `out` klasörünü temizleyeyim.

Tamamlandı. `Siparis` sınıfına `toplamAdet()` metodu eklendi:

- **src/siparis/Siparis.java** — Kalemlerin adetlerinin toplamını dönen `toplamAdet()` metodu, mevcut `toplam()` metodunun stiline uygun şekilde eklendi.
- **test/siparis/SiparisTest.java** — Yeni metod için üç kontrol eklendi (boş sipariş, tek kalem, birden fazla kalem).

Doğrulama: `javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest` komutu çalıştırıldı, 6 testin tamamı geçti ("all tests passed"). Derleme çıktısı `out` klasörü silindi; projede yalnızca istenen değişiklikler kaldı.