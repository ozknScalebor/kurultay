Şimdi düzeltiyorum. Önce senaryoyu yakalayan testi ekleyip mevcut kodla çalıştıracağım (testin hatayı gerçekten yakaladığını görmek için), sonra `Kalem.tutar()` düzeltmesini yapıp testleri tekrar çalıştıracağım.

Test eklendi. Şimdi mevcut (henüz düzeltilmemiş) kodla çalıştırıp yeni testlerin hatayı yakaladığını doğruluyorum:

Yeni testler hatayı yakaladı: %15 ve %25 indirimli senaryolar FAIL (tam fiyat çıktığı için), %100 ise zaten doğruydu. Şimdi asıl düzeltmeyi uyguluyorum:

Tüm testler geçti. Kalan tek iş: bu konudaki proje hafızasını güncellemek (artık "onay bekliyor" değil, düzeltildi durumunda).

Düzeltme tamamlandı, testler geçiyor.

## Yapılan değişiklikler

**1. Düzeltme — `src\siparis\Kalem.java` (tek satır):**
```java
return brut * (1 - indirimYuzde / 100.0);   // önceden: indirimYuzde / 100
```

**2. Eklenen testler — `test\siparis\SiparisTest.java`:**
- Müşterinin senaryosu: 19,90 TL × 3 adet, %15 indirim → beklenen **50,75**
- %25 indirim: 12,50 × 2 → beklenen **18,75**
- %100 indirim: beklenen **0,00**

## Test sonuçları

Önce testleri eski (hatalı) kodda çalıştırdım — testlerin hatayı gerçekten yakaladığını kanıtlamak için:

```
FAIL customer case: 3 books with 15% discount: expected 50.75, got 59.7
FAIL 25% discount on two pens: expected 18.75, got 25.0
ok   100% discount on a notebook
2 test(s) failed
```

Ardından düzeltmeyi uygulayıp yeniden çalıştırdım:

```
ok   two pens
ok   pens and a notebook
ok   an empty order
ok   customer case: 3 books with 15% discount
ok   25% discount on two pens
ok   100% discount on a notebook
all tests passed
```

## Özet

- Müşterinin gördüğü hata (59,70 TL yerine 50,75 TL) artık regresyon testiyle koruma altında; tüm 6 test geçiyor.
- Daha önce bahsettiğim ikincil etken (double + `Math.round` kuruş yuvarlaması) bu senaryoda doğru sonuç veriyor (50,745 → 50,75); dokunmadım. İleride kuruş sınırında tutarsızlık şikâyeti gelirse ayrıca değerlendirilebilir.