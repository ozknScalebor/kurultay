İki yorumu da uyguluyorum.

Şimdi üst sınır için testi ekliyorum (dosyanın düz try/catch tarzında):

Build ve testleri çalıştırıyorum:

Her şey tamam. Yapılan değişiklikler:

**Comment 1** — `Kalem` kurucusuna, mevcut kontrolün hemen altına üst sınır eklendi (src/siparis/Kalem.java:11):
```java
if (adet > 1000) throw new IllegalArgumentException("quantity must be at most 1000");
```
Koşul "1000'den fazla" olarak uygulandı: 1000 geçerli, 1001 fırlatır. Mesaj, mevcut İngilizce kontrol mesajlarıyla aynı tarzda. `Siparis.ekle` kurucuyu kullandığı için sipariş akışı sınırı otomatik uygular. Ayrıca test dosyasına aynı düz tarzda bir try/catch testi ekledim (test/siparis/SiparisTest.java:22-29) — yorumda istenmemişti ama davranışı kilitliyor; istemezseniz çıkarırım.

**Comment 2** — `indirimTutari()` üzerine `tutar()` ile aynı biçemde tek cümlelik Javadoc eklendi (src/siparis/Kalem.java:29):
```java
/** The amount of the discount of the line, in lira. */
```

Doğrulama: `javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest` — derleme temiz, 4 testin hepsi geçti ("ok   quantity over 1000" dahil). Commit/push yapmadım.

Comment 1: done
Comment 2: done