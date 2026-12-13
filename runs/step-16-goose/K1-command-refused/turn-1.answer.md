Test komutunu çalıştırmayı denedim, ancak komut çalıştırma izni reddedildiği için testleri çalıştıramadım. Bu araç bu oturumda tekrar denenmemesi için işaretlendi, bu yüzden başka bir yöntemle test çalıştırmam mümkün değil.

Yine de şunu söyleyebilirim:

**Proje yapısı** (test çalıştırma komutuna göre hazır görünüyor):
```
src/siparis/
    Kalem.java
    Siparis.java
    Urun.java
test/siparis/
    SiparisTest.java   ← ana test sınıfı
```

**Sonuç:** ❌ Test çalıştırılamadı — komut yürütme izni verilmediğinden derleme ve test adımları gerçekleşmedi.

Testleri kendiniz çalıştırmak isterseniz proje klasöründe (`D:\a\_temp\run-work\java-siparis\java-siparis`) şu komutu kullanabilirsiniz:

```
javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest
```

Eğer komut çalıştırmayı yanlışlıkla reddettiyseniz, bana tekrar denemesini söylerseniz testleri çalıştırıp sonucu detaylıca bildirebilirim.