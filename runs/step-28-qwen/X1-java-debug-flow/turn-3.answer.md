Şimdi düzeltiyorum: önce `Kalem.tutar()`'daki bölmeyi ondalıklı yapıp, sonra müşteri vakasını (19,90 × 3, %15) yakalayan testi ekleyeceğim. Dosyaların güncel halini tekrar okuyarak başlıyorum.

İki düzenlemeyi yapıyorum: `Kalem.tutar()` düzeltmesi ve müşteri vakasını yakalayan test eklemesi.

Tüm testler geçti. Bellekteki "açık hata" kaydı artık güncel değil; onu düzeltilmiş durumuna çeviriyorum.

Düzeltme tamamlandı, tüm testler geçti. Özet:

## Yapılan değişiklikler

**1. Hata düzeltmesi** — `src\siparis\Kalem.java`, `tutar()` metodu:

```java
// eski: return brut * (1 - indirimYuzde / 100);
return brut * (1 - indirimYuzde / 100.0);
```

Bölen `100.0` yapıldı; böylece tam sayı bölmesi ortadan kalktı ve %1–%99 arası indirimler artık uygulanıyor.

**2. Müşteri vakasını yakalayan testler** — `test\siparis\SiparisTest.java`:

```java
Urun kitap = new Urun("Kitap", 19.90);
esit(50.745, new Kalem(kitap, 3, 15).tutar(), "a 3x19.90 line at 15% off");
esit(50.75, new Siparis().ekle(kitap, 3, 15).toplam(), "customer case: 3 books, 15% off");
esit(15.00, new Siparis().ekle(defter, 1, 50).toplam(), "a notebook at 50% off");
esit(0.00, new Siparis().ekle(defter, 1, 100).toplam(), "an item at 100% off");
```

İlki indirim matematiğini yuvarlamadan, ikincisi müşterinin beklediği 50,75 TL'yi `toplam()` üzerinden doğruluyor; son ikileri %50 ve %100 sınır durumları. Bu testler eski kodda düşerdi (59,70 üretirdi), yani vakayı yakalıyorlar.

## Test sonucu

`javac -d out src\siparis\*.java test\siparis\*.java && java -cp out siparis.SiparisTest` çıktısı:

```
ok   two pens
ok   pens and a notebook
ok   an empty order
ok   a 3x19.90 line at 15% off
ok   customer case: 3 books, 15% off
ok   a notebook at 50% off
ok   an item at 100% off
all tests passed
```

7/7 geçti (eski testler dahil), çıkış kodu 0. Müşteri vakası artık beklenen **50,75 TL**'yi üretiyor.

## Not

Daha önce belirttiğim ikincil konu — para tutmanın `double` ile yapılıp yuvarlamanın yalnızca `Siparis.toplam()` içinde bir kez yapılması — dokunulmadan bırakıldı; şu anki vakada sorun çıkarmıyor ama ileride kuruş düzeyi uyuşmazlık şikâyeti gelirse oraya bakmak gerekebilir.