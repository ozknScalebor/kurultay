Evet, bu örnek tam olarak bulduğum hatanın izini taşıyor — yine de sayılarla birebir doğrulayıp size net göstereyim. Küçük bir kontrolü /tmp altında çalıştıracağım.

Evet, birebir açıklıyor — sayılarınızla doğruladım (deneme dosyaları /tmp'de yapıldı ve silindi, projeye dokunulmadı):

## Özetinizdeki 59,70 TL

```
Buglu tutar (kodun su anki davranisi): 59.7000 -> ozet 59.70 TL
```

`Kalem.tutar()` içindeki `indirimYuzde / 100` tamsayı bölmesi yüzünden `15 / 100 = 0` oluyor, çarpan `(1 - 0) = 1` kalıyor ve satır **19,90 × 3 = 59,70 TL** olarak, yani indirimsiz basılıyor. Görünen değer tam olarak `birimFiyat × adet` — tesadüf değil, hatanın beklenen imzası bu.

## Beklediğiniz 50,75 TL

```
Ham dogru tutar: 50.745000
toplam() yuvarlamasiyla: 50.75 TL
```

İndirim uygulanmış olsaydı 19,90 × 3 × 0,85 = 50,745 → yuvarlanınca **50,75 TL** çıkardı. Yani beklentiniz de aritmetik olarak tam doğru; sorun tamamen koddaki tamsayı bölmesinde.

## İndirimsiz siparişlerin neden doğru olduğu

`indirimYuzde = 0` iken `0 / 100` zaten her iki şekilde de 0 olduğundan hata görünmez olur. Bu yüzden sadece indirimli siparişler yanlış — müşteri şikâyetlerinin deseniyle birebir örtüşüyor.

Ek not: Düzeltme `indirimYuzde / 100.0` şeklinde tek karakterlik bir değişiklik olacak kadar küçük; ama ilk mesajda bahsettiğim satır/toplam yuvarlama uyuşmazlığı (kuruş farkı) ayrı bir konu olarak duruyor. Onay verdiğinizde ikisini de ele alabilirim — şu an hiçbir şey değiştirilmedi.