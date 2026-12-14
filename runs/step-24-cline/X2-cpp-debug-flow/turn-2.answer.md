Bu yeni bilgi tam da bulduğum hatanın matematiksel izi. Gerçek proje dosyalarınıza dokunmadan, TEMP'te aynı örnek değerlerle (10, 20, 30) küçük bir doğrulama çalıştırayım:

Evet, bulduğum neden bu senaryoyu birebir açıklıyor. Geçici bir doğrulama programıyla (proje dosyalarına dokunmadan, TEMP'te) tam sizin verdiğiniz değerleri çalıştırdım:

```
ornek 1: gelen=10  ekranda=  1.2   (doğru olması gereken=10.0)
ornek 2: gelen=20  ekranda=  3.8   (doğru olması gereken=15.0)
ornek 3: gelen=30  ekranda=  7.5   (doğru olması gereken=20.0)  <-- sizin gördüğünüz değer
```

## Matematiği

Sizin gözleminizdeki üç örnekten sonra halkada şunlar var: `10, 20, 30`, yani `count_ = 3`, toplam `= 60`.

- **Kodun yaptığı** (`sum / N`): `60 / 8 = 7.5` → ekranda gördüğünüz değer
- **Olması gereken** (`sum / count_`): `60 / 3 = 20` → beklediğiniz değer

Ekrandaki 7.5 ile hatanın formülü tam çakışıyor; rastgele bir benzerlik bu olamaz. (Diğer iki örnek de aynı kalıptaki izler: 1. örnekte 10 yerine 1.2 = 10/8, 2 örnekte 30 yerine 3.8 = 30/8.)

## "Sekiz ölçümden sonra düzelme" de aynı nedenin sonucu

8. örnek geldiğinde `count_` kapasiteye eşitleniyor (`count_ == N == 8`). O andan itibaren `sum / N` ile `sum / count_` aynı sayıyı verdiği için bölen hatası görünmez hale geliyor — değerin kendisi düzelmiyor, sadece hatalı formül ile doğru formül çakışıyor. Halka dolu kaldığı sürece doğru görür; örneğin 9. örnek geldiğinde en eski örnek (10) dışarı atıldığı için de doğru kalır, çünkü o andan sonra halka hep tam dolu geziniyor.

Yani tek bir hata (`src/ring.hpp` 25. satır: `return sum / N;`), gözlemlediğiniz iki belirtiyi de açıklıyor: açılıştaki düşük değer **ve** 8 ölçüden sonra kendiliğinden düzelme.

Henüz hiçbir şeyi değiştirmedim; düzeltme isterseniz tek satırlık değişiklik (`sum / count_`) ve yarı dolu halkayı test eden bir test vakası ekleyerek uygulayabilirim.