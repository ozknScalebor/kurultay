Projeyi önce kısaca inceleyip ardından verilen komutlarla testleri çalıştıracağım.

Komut çalıştırma isteğim onaylanmadı, bu yüzden devam edemeden önce durum hakkında sizi bilgilendirmek istiyorum.

**Ne yapmaya çalıştım?**
1. Proje dosyalarını listelemek (`Get-ChildItem -Recurse -File`)
2. Verilen komutlarla derleyip testleri çalıştırmak:
   ```
   javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest
   ```

**Sorun:** Her iki komut da (dosya listeleme ve test çalıştırma) tarafınızca reddedildi. Test sonucunu söyleyebilmem için testleri fiilen çalıştırmam gerekiyor — sadece dosyaları okuyarak testlerin geçip geçmediğini doğrulayamam.

Nasıl ilerlemek istersiniz?

1. **Komutları onaylayın** — aynı komutları tekrar çalıştırmayı deneyebilirim; böylece size gerçek derleme ve test çıktısını raporlarım.
2. **Yalnızca statik inceleme** — Komut çalıştırmadan, test dosyalarını ve kaynak kodu okuyarak testlerin neyi kontrol ettiğini ve olası sorunları özetleyebilirim. Ancak bu, testlerin "geçti/kaldı" sonucunu **kesin olarak söylemez**.

Hangisini tercih edersiniz? (Genellikle birinci seçenek için araç çağrısı onayı penceresinden "Allow/İzin ver" seçmeniz yeterli olur.)