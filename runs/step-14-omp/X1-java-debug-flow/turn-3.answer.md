Tamamlandı. Testlerin tamamı geçti, müşterinin vakası artık doğru.

## Yapılan değişiklik

**`src/siparis/Kalem.java` — `tutar()`:** Artık tam sayı kuruş üzerinden hesaplıyor:

```java
long brutKurus = Math.round(urun.birimFiyat() * 100) * adet;
long satirKurus = (brutKurus * (100 - indirimYuzde) + 50) / 100;
return satirKurus / 100.0;
```

Neden tek karakterlik `/100.0` düzeltmesi değil: onu denemiştim (önceki turda hesapladım), `19.90 × 3 × 0.85` double'da `50.74499999…`'a düşüyor ve `Math.round` **50,74** veriyor — müşteri 50,75 bekliyor, yani şikayet bir kuruş farkla devam edecekti. Kuruş-bazlı tam sayı matematiği (`+ 50` ile yarım-yukarı yuvarlama) 50,745'i tam olarak 50,75'e yuvarlıyor. Yan etki olarak artık her satır tutarı kuruşa tam oturuyor; özetteki satır toplamları ile Total daima tutarlı.

**`test/siparis/SiparisTest.java`** — iki test eklendi:
- `15% off three books`: 19,90 × 3, %15 → 50,75 bekler (eski kodda 59,70 çıkardı; bug'ı yakalar)
- `100% discount`: satır tamamen indirimsiz → 0,00

## Test sonucu

```
ok   two pens
ok   pens and a notebook
ok   15% off three books
ok   100% discount
ok   an empty order
all tests passed
```

Komut: projenin kendi komutu `javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest`. Ek olarak müşterinin birebir vakasını özet üzerinden koştum, görünen yüzey de doğru:

```
Kitap        x3      50.75 TL
Toplam               50.75 TL
```

Mevcut üç test de (indirimsiz toplamlar) bozulmadan geçti.