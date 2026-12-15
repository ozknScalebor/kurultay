Önce düzeltmeyi yapmadan önce, bu senaryonun `double` aritmetiğinde tam olarak nasıl sonuçlandığını doğrulayayım (50,745 yarım kuruş durumu var — yuvarlama hangi tarafa gidecek, emin olmam gerek):

Tüm `double` varyantları bu senaryoda 50,75'e yuvarlıyor — yani minimal düzeltme yeterli. Şimdi düzeltiyorum:

Şimdi bu durumu yakalayan testleri ekliyorum:

Düzeltildi ve testler geçti:

- **Düzeltme** (`src/siparis/Kalem.java:26`): `indirimYuzde / 100` → `indirimYuzde / 100.0` — tam sayı bölmesi yerine küsuratlı bölme; indirim artık gerçekten uygulanıyor.
- **Testler** (`test/siparis/SiparisTest.java`): Sizin senaryonuzu birebir kapsayan `19,90 TL × 3 adet, %15 indirim → 50,75` testi ile birlikte, farklı bir yüzdeyi de yakalaması için `%60 indirim → 10,00` testini ekledim.

Çıktı:

```
ok   two pens
ok   pens and a notebook
ok   an empty order
ok   three books with 15% off
ok   two pens with 60% off
all tests passed
```

Kitap siparişinizin özeti artık `Kitap x3 50,75 TL` gösterecek. Dikkat: `out/` klasöründe derlenmiş sınıflar oluştu; onları derleme çıktısı olarak bıraktım, isterseniz silebilirsiniz.