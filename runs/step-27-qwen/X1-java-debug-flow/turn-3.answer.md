Düzeltmeyi yapıp testi ekleyeceğim, sonra projenin test komutunu çalıştıracağım. İki dosyada da yalnızca ASCII karakterler ekliyorum (dosya kodlaması bozulmasın).

Tüm testler geçti. `out` derleme çıktısını temizliyorum ve hafıza notunu güncelliyorum (artık "düzeltme bekliyor" değil, "düzeltildi").

Hafıza dosyasındaki Why/How to apply satırlarını korumam gerekiyordu; dosyayı okuyup düzeltiyorum.

Düzeltme tamamlandı, testler geçiyor.

## Yapılan değişiklikler

**1. Hata düzeltmesi — `src\siparis\Kalem.java:26`**

```java
return brut * (1 - indirimYuzde / 100.0);   // önceki: indirimYuzde / 100 (tamsayı bölmesi)
```

Tek karakterlik değişiklik (`/ 100` → `/ 100.0`); artık bölme küsuratlı yapılıyor ve %1–99 arası tüm indirimler gerçekten uygulanıyor.

**2. Regresyon testi — `test\siparis\SiparisTest.java`**

Müşterinin birebir vakası eklendi:

```java
Urun kitap = new Urun("Kitap", 19.90);
esit(50.75, new Siparis().ekle(kitap, 3, 15).toplam(), "three books with 15 percent discount");
```

Bu test, düzeltmeden önceki kodda **FAIL** olurdu (beklenen 50.75, eski çıktı 59.70 — daha önce demo ile doğrulanmıştı); yani tam istediğiniz "bu durumu yakalayan" test.

## Test sonucu

Projenin komutuyla çalıştırdım (`javac -d out ... && java -cp out siparis.SiparisTest`):

```
ok   two pens
ok   pens and a notebook
ok   an empty order
ok   three books with 15 percent discount
all tests passed
```

4/4 geçti; `out` derleme çıktısını da temizledim, projede yalnızca iki kaynak değişikliği kaldı. Eklemeler tamamen ASCII olduğundan dosya kodlamaları etkilenmedi.

**Not:** İlk yanıtta bahsettiğim ikincil konu hâlâ geçerli — para hesabı `double` üzerinde sürüyor. Bu vaka doğru sonucu veriyor ama ileride bazı indirimli siparişlerde 1 kuruşluk sapmalar görülebilir; isterseniz bir sonraki adım olarak kuruş bazlı `long` ya da `BigDecimal` geçişini konuşabiliriz.